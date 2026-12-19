-- =============================================================================
-- NKA WARI — A2.2b-1 / LOT A (LOT-A-REVIEW + SETUP-PLAN-05.2)
-- FICHIER : src/db/sql/a2_2b_1/006_compensation_lock_security_definer.sql
-- OBJET   : Verrouillage exclusif et lecture minimale d'une écriture d'origine
--           pour createLedgerCompensation() SANS accorder UPDATE, DELETE ni
--           TRUNCATE sur public.transactions à ai_studio_app_user.
-- CIBLE   : PostgreSQL 18.7..18.x (sous rôle ai_studio_admin)
-- STATUT  : PRÉPARÉ ET DURCI — NON EXÉCUTÉ (en attente de campagne PG 18.7 réelle)
-- =============================================================================
-- NOTE DE SÉCURITÉ CRITIQUE :
--   Le GUC `nkawari.auth_user_id` est un garde-fou applicatif interne établi
--   dans la même transaction par `runAuthenticatedTransaction()` (set_config
--   local `is_local = true`) après vérification serveur du jeton Firebase par
--   `requireAuth` + résolution `resolveDbUserFromRequest`.
--   Ce GUC NE CONSTITUE PAS une preuve cryptographique autonome face à une
--   session SQL directe sous `ai_studio_app_user`.
--
-- CONTRÔLES AJOUTÉS EN SETUP-PLAN-05.2 :
--   1. Précontrôle des attributs de rôle `ai_studio_app_user` (SUPERUSER,
--      CREATEDB, CREATEROLE, REPLICATION, BYPASSRLS tous à FALSE).
--   2. Précontrôle récursif (`pg_auth_members`) des appartenances directes ET
--      indirectes à tout rôle puissant ou prédéfini sensible.
--   3. Précontrôle des privilèges hérités sur les schémas `public` /
--      `nkawari_internal` et les tables `transactions`, `document_counters`,
--      `transfers`.
--   4. Précontrôle du propriétaire réel (`ai_studio_admin`), des droits
--      `SELECT`+`UPDATE` nécessaires à `FOR UPDATE` pour `ai_studio_admin`,
--      et de l'absence de RLS/politiques inattendues sur `public.transactions`.
--   5. Précontrôle exact des 16 types SQL retournés + `user_id` sur
--      `public.transactions` (`format_type(atttypid, atttypmod)`).
--   6. Post-contrôle complet : `SECURITY DEFINER`, `VOLATILE`, `proretset`,
--      `search_path=pg_catalog, pg_temp`, `pg_get_function_result`, ACL exacte
--      (`proacl` limité au propriétaire et à `ai_studio_app_user`), et absence
--      totale de UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER (table & colonne).
-- =============================================================================

BEGIN;

-- =============================================================================
-- 0. PRÉCONTRÔLES DE VERSION, RÔLES, RLS, TYPES, PRIVILÈGES ET SOCLE POST_PHASE2
-- =============================================================================
DO $$
DECLARE
  v_pg_ver_num   INTEGER;
  v_app_role     RECORD;
  v_admin_role   RECORD;
  v_bad_member   TEXT;
  v_tx_oid       OID;
  v_tx_owner     TEXT;
  v_tx_rls       BOOLEAN;
  v_tx_force_rls BOOLEAN;
  v_policy_cnt   INTEGER;
  v_expected_col RECORD;
  v_actual_type  TEXT;
  v_trig_cnt     INTEGER;
BEGIN
  -- 0.1 Version PostgreSQL 18.7..18.x uniquement
  v_pg_ver_num := pg_catalog.current_setting('server_version_num')::INTEGER;
  IF v_pg_ver_num < 180007 OR v_pg_ver_num >= 190000 THEN
    RAISE EXCEPTION 'Migration 006 : PostgreSQL 18.7 minimum requis dans la branche 18.x (détecté: %, server_version_num=%)',
      pg_catalog.version(), v_pg_ver_num;
  END IF;

  -- 0.2 Identité d'exécution stricte & attributs de moindre privilège de ai_studio_admin
  IF CURRENT_USER <> 'ai_studio_admin' THEN
    RAISE EXCEPTION 'Migration 006 : doit être exécutée sous ai_studio_admin (actuel: %)',
      CURRENT_USER;
  END IF;

  SELECT r.oid, r.rolsuper, r.rolcreatedb, r.rolcreaterole, r.rolreplication, r.rolbypassrls
  INTO v_admin_role
  FROM pg_catalog.pg_roles AS r
  WHERE r.rolname = 'ai_studio_admin';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Migration 006 : rôle ai_studio_admin introuvable';
  END IF;

  IF v_admin_role.rolsuper
     OR v_admin_role.rolcreatedb
     OR v_admin_role.rolcreaterole
     OR v_admin_role.rolreplication
     OR v_admin_role.rolbypassrls THEN
    RAISE EXCEPTION 'Migration 006 sécurité : ai_studio_admin possède un attribut privilégié hors moindre privilège (super=%, createdb=%, createrole=%, replication=%, bypassrls=%)',
      v_admin_role.rolsuper, v_admin_role.rolcreatedb, v_admin_role.rolcreaterole,
      v_admin_role.rolreplication, v_admin_role.rolbypassrls;
  END IF;

  -- Appartenances directes ET indirectes interdites pour ai_studio_admin
  WITH RECURSIVE admin_role_tree AS (
    SELECT m.roleid
    FROM pg_catalog.pg_auth_members AS m
    WHERE m.member = v_admin_role.oid
    UNION
    SELECT m.roleid
    FROM pg_catalog.pg_auth_members AS m
    JOIN admin_role_tree AS rt ON rt.roleid = m.member
  )
  SELECT r.rolname
  INTO v_bad_member
  FROM admin_role_tree AS rt
  JOIN pg_catalog.pg_roles AS r ON r.oid = rt.roleid
  WHERE r.rolname IN (
    'pg_read_all_data',
    'pg_write_all_data',
    'pg_execute_server_program',
    'pg_read_server_files',
    'pg_write_server_files',
    'pg_signal_backend',
    'pg_monitor',
    'pg_read_all_settings',
    'pg_read_all_stats',
    'pg_stat_scan_tables',
    'pg_checkpoint',
    'pg_maintain',
    'pg_create_subscription',
    'pg_use_reserved_connections',
    'pg_database_owner'
  )
  OR r.rolsuper
  OR r.rolcreatedb
  OR r.rolcreaterole
  OR r.rolreplication
  OR r.rolbypassrls
  LIMIT 1;

  IF v_bad_member IS NOT NULL THEN
    RAISE EXCEPTION 'Migration 006 sécurité : ai_studio_admin hérite (directement ou indirectement) du rôle sensible %',
      v_bad_member;
  END IF;

  -- 0.3 Attributs stricts du rôle applicatif ai_studio_app_user
  SELECT r.oid, r.rolsuper, r.rolcreatedb, r.rolcreaterole, r.rolreplication, r.rolbypassrls
  INTO v_app_role
  FROM pg_catalog.pg_roles AS r
  WHERE r.rolname = 'ai_studio_app_user';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Migration 006 : rôle ai_studio_app_user introuvable';
  END IF;

  IF v_app_role.rolsuper
     OR v_app_role.rolcreatedb
     OR v_app_role.rolcreaterole
     OR v_app_role.rolreplication
     OR v_app_role.rolbypassrls THEN
    RAISE EXCEPTION 'Migration 006 sécurité : ai_studio_app_user possède un attribut privilégié interdit (super=%, createdb=%, createrole=%, replication=%, bypassrls=%)',
      v_app_role.rolsuper, v_app_role.rolcreatedb, v_app_role.rolcreaterole,
      v_app_role.rolreplication, v_app_role.rolbypassrls;
  END IF;

  -- 0.4 Appartenances directes ET indirectes, options PG 18 (admin_option, inherit_option, set_option)
  --     et droits SET ROLE / USAGE / MEMBER pour ai_studio_app_user
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_auth_members AS m
    WHERE m.member = v_app_role.oid
      AND (m.admin_option OR m.inherit_option OR m.set_option)
  ) THEN
    RAISE EXCEPTION 'Migration 006 sécurité : ai_studio_app_user dispose d''une appartenance de rôle avec ADMIN/INHERIT/SET OPTION';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_auth_members AS m
    WHERE m.grantor = v_app_role.oid
  ) THEN
    RAISE EXCEPTION 'Migration 006 sécurité : ai_studio_app_user ne doit jamais être grantor d''appartenance de rôle';
  END IF;

  WITH RECURSIVE role_tree AS (
    SELECT m.roleid
    FROM pg_catalog.pg_auth_members AS m
    WHERE m.member = v_app_role.oid
    UNION
    SELECT m.roleid
    FROM pg_catalog.pg_auth_members AS m
    JOIN role_tree AS rt ON rt.roleid = m.member
  )
  SELECT r.rolname
  INTO v_bad_member
  FROM role_tree AS rt
  JOIN pg_catalog.pg_roles AS r ON r.oid = rt.roleid
  WHERE r.rolname IN (
    'ai_studio_admin',
    'pg_read_all_data',
    'pg_write_all_data',
    'pg_execute_server_program',
    'pg_read_server_files',
    'pg_write_server_files',
    'pg_signal_backend',
    'pg_monitor',
    'pg_read_all_settings',
    'pg_read_all_stats',
    'pg_stat_scan_tables',
    'pg_checkpoint',
    'pg_maintain',
    'pg_create_subscription',
    'pg_use_reserved_connections',
    'pg_database_owner'
  )
  OR r.rolsuper
  OR r.rolcreatedb
  OR r.rolcreaterole
  OR r.rolreplication
  OR r.rolbypassrls
  LIMIT 1;

  IF v_bad_member IS NOT NULL THEN
    RAISE EXCEPTION 'Migration 006 sécurité : ai_studio_app_user hérite (directement ou indirectement) du rôle sensible %',
      v_bad_member;
  END IF;

  -- Vérification explicite pg_has_role('SET') / ('USAGE') / ('MEMBER') vers ai_studio_admin
  IF pg_catalog.pg_has_role(v_app_role.oid, v_admin_role.oid, 'MEMBER')
     OR pg_catalog.pg_has_role(v_app_role.oid, v_admin_role.oid, 'USAGE')
     OR pg_catalog.pg_has_role(v_app_role.oid, v_admin_role.oid, 'SET') THEN
    RAISE EXCEPTION 'Migration 006 sécurité : ai_studio_app_user peut endosser ou hériter de ai_studio_admin (MEMBER/USAGE/SET)';
  END IF;

  -- Interdiction absolue pour ai_studio_app_user de posséder la base ou un objet dans public/nkawari_internal
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_database d
    WHERE d.datname = pg_catalog.current_database() AND d.datdba = v_app_role.oid
  ) OR EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN ('public', 'nkawari_internal') AND c.relowner = v_app_role.oid
  ) THEN
    RAISE EXCEPTION 'Migration 006 sécurité : ai_studio_app_user ne doit posséder ni la base ni aucun objet dans public/nkawari_internal';
  END IF;

  -- 0.5 Privilèges hérités sur les schémas sensibles
  IF pg_catalog.has_schema_privilege('ai_studio_app_user', 'public', 'CREATE') THEN
    RAISE EXCEPTION 'Migration 006 sécurité : ai_studio_app_user ne doit pas détenir CREATE sur le schéma public';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = 'nkawari_internal') THEN
    IF pg_catalog.has_schema_privilege('ai_studio_app_user', 'nkawari_internal', 'USAGE')
       OR pg_catalog.has_schema_privilege('ai_studio_app_user', 'nkawari_internal', 'CREATE') THEN
      RAISE EXCEPTION 'Migration 006 sécurité : ai_studio_app_user ne doit pas accéder au schéma nkawari_internal';
    END IF;
  END IF;

  -- 0.6 Table public.transactions : existence, propriété, RLS et politiques
  SELECT c.oid, pg_catalog.pg_get_userbyid(c.relowner), c.relrowsecurity, c.relforcerowsecurity
  INTO v_tx_oid, v_tx_owner, v_tx_rls, v_tx_force_rls
  FROM pg_catalog.pg_class AS c
  JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'transactions' AND c.relkind IN ('r', 'p');

  IF v_tx_oid IS NULL THEN
    RAISE EXCEPTION 'Migration 006 : table public.transactions introuvable';
  END IF;

  IF v_tx_owner IS DISTINCT FROM 'ai_studio_admin' THEN
    RAISE EXCEPTION 'Migration 006 sécurité : propriétaire inattendu pour public.transactions (attendu: ai_studio_admin, actuel: %)',
      v_tx_owner;
  END IF;

  IF NOT pg_catalog.has_table_privilege('ai_studio_admin', v_tx_oid, 'SELECT')
     OR NOT pg_catalog.has_table_privilege('ai_studio_admin', v_tx_oid, 'UPDATE') THEN
    RAISE EXCEPTION 'Migration 006 : ai_studio_admin doit détenir SELECT et UPDATE sur public.transactions pour exécuter FOR UPDATE';
  END IF;

  SELECT COUNT(*)::INTEGER
  INTO v_policy_cnt
  FROM pg_catalog.pg_policies
  WHERE schemaname = 'public' AND tablename = 'transactions';

  IF v_tx_rls OR v_tx_force_rls OR v_policy_cnt > 0 THEN
    RAISE EXCEPTION 'Migration 006 précontrôle RLS : configuration RLS/politique inattendue sur public.transactions (rls=%, force_rls=%, policies=%) — revue explicite requise avant exécution',
      v_tx_rls, v_tx_force_rls, v_policy_cnt;
  END IF;

  -- 0.7 Privilèges interdits pour ai_studio_app_user sur tables sensibles (table + colonnes)
  IF pg_catalog.has_table_privilege('ai_studio_app_user', v_tx_oid, 'UPDATE')
     OR pg_catalog.has_any_column_privilege('ai_studio_app_user', v_tx_oid, 'UPDATE')
     OR pg_catalog.has_table_privilege('ai_studio_app_user', v_tx_oid, 'DELETE')
     OR pg_catalog.has_table_privilege('ai_studio_app_user', v_tx_oid, 'TRUNCATE')
     OR pg_catalog.has_table_privilege('ai_studio_app_user', v_tx_oid, 'REFERENCES')
     OR pg_catalog.has_any_column_privilege('ai_studio_app_user', v_tx_oid, 'REFERENCES')
     OR pg_catalog.has_table_privilege('ai_studio_app_user', v_tx_oid, 'TRIGGER') THEN
    RAISE EXCEPTION 'Migration 006 sécurité : ai_studio_app_user détient un privilège interdit sur public.transactions';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'document_counters' AND c.relkind IN ('r', 'p')
  ) THEN
    IF pg_catalog.has_table_privilege('ai_studio_app_user', 'public.document_counters', 'INSERT')
       OR pg_catalog.has_table_privilege('ai_studio_app_user', 'public.document_counters', 'UPDATE')
       OR pg_catalog.has_any_column_privilege('ai_studio_app_user', 'public.document_counters', 'UPDATE')
       OR pg_catalog.has_table_privilege('ai_studio_app_user', 'public.document_counters', 'DELETE')
       OR pg_catalog.has_table_privilege('ai_studio_app_user', 'public.document_counters', 'TRUNCATE')
       OR pg_catalog.has_table_privilege('ai_studio_app_user', 'public.document_counters', 'REFERENCES')
       OR pg_catalog.has_table_privilege('ai_studio_app_user', 'public.document_counters', 'TRIGGER') THEN
      RAISE EXCEPTION 'Migration 006 sécurité : ai_studio_app_user détient un privilège interdit sur public.document_counters';
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'transfers' AND c.relkind IN ('r', 'p')
  ) THEN
    IF pg_catalog.has_table_privilege('ai_studio_app_user', 'public.transfers', 'INSERT')
       OR pg_catalog.has_table_privilege('ai_studio_app_user', 'public.transfers', 'UPDATE')
       OR pg_catalog.has_any_column_privilege('ai_studio_app_user', 'public.transfers', 'UPDATE')
       OR pg_catalog.has_table_privilege('ai_studio_app_user', 'public.transfers', 'DELETE')
       OR pg_catalog.has_table_privilege('ai_studio_app_user', 'public.transfers', 'TRUNCATE')
       OR pg_catalog.has_table_privilege('ai_studio_app_user', 'public.transfers', 'REFERENCES')
       OR pg_catalog.has_table_privilege('ai_studio_app_user', 'public.transfers', 'TRIGGER') THEN
      RAISE EXCEPTION 'Migration 006 sécurité : ai_studio_app_user détient un privilège interdit sur public.transfers';
    END IF;
  END IF;

  -- 0.8 Prérequis POST_PHASE2 (FK composites + triggers actifs)
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint con
    WHERE con.conrelid = v_tx_oid
      AND con.conname IN ('fk_tx_account_composite', 'fk_tx_transfer_composite')
      AND con.convalidated
    HAVING COUNT(*) = 2
  ) THEN
    RAISE EXCEPTION 'Migration 006 : prérequis POST_PHASE2 (002_phase2_backfill_and_constraints.sql) absents ou invalides';
  END IF;

  SELECT COUNT(*)::INTEGER
  INTO v_trig_cnt
  FROM pg_catalog.pg_trigger AS tg
  JOIN pg_catalog.pg_class AS c ON c.oid = tg.tgrelid
  JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND NOT tg.tgisinternal
    AND tg.tgenabled <> 'D'
    AND (
      (c.relname = 'transactions' AND tg.tgname IN ('trg_transactions_block_transfer_leg_upd', 'trg_transactions_block_transfer_leg_del'))
      OR (c.relname = 'transfers' AND tg.tgname = 'trg_transfers_block_direct_mutation')
    );

  IF v_trig_cnt <> 3 THEN
    RAISE EXCEPTION 'Migration 006 : triggers de protection Phase 2 manquants ou désactivés (trouvés: %/3)',
      v_trig_cnt;
  END IF;

  -- 0.9 Vérification exacte des types SQL réels des 16 colonnes retournées + user_id
  FOR v_expected_col IN
    SELECT * FROM (VALUES
      ('id',                'integer'),
      ('user_id',           'integer'),
      ('account_id',        'integer'),
      ('space_type',        'text'),
      ('scope_id',          'integer'),
      ('personal_space_id', 'integer'),
      ('business_space_id', 'integer'),
      ('activity_id',       'integer'),
      ('direction',         'text'),
      ('entry_kind',        'text'),
      ('amount',            'numeric(18,2)'),
      ('currency',          'text'),
      ('label',             'text'),
      ('status',            'text'),
      ('transfer_id',       'integer'),
      ('transfer_group_id', 'uuid'),
      ('reversal_of_id',    'integer')
    ) AS cols(col_name, expected_type)
  LOOP
    SELECT pg_catalog.format_type(a.atttypid, a.atttypmod)
    INTO v_actual_type
    FROM pg_catalog.pg_attribute AS a
    WHERE a.attrelid = v_tx_oid
      AND a.attname = v_expected_col.col_name
      AND a.attnum > 0
      AND NOT a.attisdropped;

    IF v_actual_type IS DISTINCT FROM v_expected_col.expected_type THEN
      RAISE EXCEPTION 'Migration 006 : type de colonne incompatible pour public.transactions.% (attendu: %, réel: %)',
        v_expected_col.col_name, v_expected_col.expected_type, COALESCE(v_actual_type, '<ABSENT>');
    END IF;
  END LOOP;
END $$;

-- =============================================================================
-- 1. FONCTION SECURITY DEFINER DE VERROUILLAGE POUR COMPENSATION (LECTURE SEULE)
--    Note PostgreSQL : les typmods des paramètres de retour (ex: NUMERIC(18,2))
--    sont ignorés dans la signature de retour ; `pg_get_function_result` renvoie
--    `amount numeric`, pleinement compatible avec `public.transactions.amount`
--    (`numeric(18,2)`) dans `RETURN QUERY`.
-- =============================================================================
CREATE OR REPLACE FUNCTION public.fn_lock_transaction_for_compensation(
  p_user_id INTEGER,
  p_tx_id   INTEGER
)
RETURNS TABLE (
  id                INTEGER,
  account_id        INTEGER,
  space_type        TEXT,
  scope_id          INTEGER,
  personal_space_id INTEGER,
  business_space_id INTEGER,
  activity_id       INTEGER,
  direction         TEXT,
  entry_kind        TEXT,
  amount            NUMERIC(18, 2),
  currency          TEXT,
  label             TEXT,
  status            TEXT,
  transfer_id       INTEGER,
  transfer_group_id UUID,
  reversal_of_id    INTEGER
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_ctx_uid_raw TEXT;
  v_ctx_uid_big BIGINT;
BEGIN
  -- 1. Vérification INCONDITIONNELLE et obligatoire du contexte applicatif
  --    (aucun bypass SESSION_USER, aucun contournement sur NULL/vide/malformé)
  v_ctx_uid_raw := pg_catalog.btrim(
    COALESCE(pg_catalog.current_setting('nkawari.auth_user_id', true), '')
  );
  IF v_ctx_uid_raw = '' OR v_ctx_uid_raw !~ '^[1-9][0-9]{0,9}$' THEN
    RAISE EXCEPTION 'Contexte d''identité applicatif nkawari.auth_user_id manquant ou invalide'
      USING ERRCODE = '42501';
  END IF;

  v_ctx_uid_big := v_ctx_uid_raw::BIGINT;
  IF v_ctx_uid_big < 1 OR v_ctx_uid_big > 2147483647 THEN
    RAISE EXCEPTION 'Contexte d''identité applicatif nkawari.auth_user_id hors plage'
      USING ERRCODE = '42501';
  END IF;

  -- 2. Garde NULL explicite avant toute comparaison numérique (cohérence migration 005)
  IF p_user_id IS NULL OR p_tx_id IS NULL THEN
    RAISE EXCEPTION 'Paramètres NULL interdits dans fn_lock_transaction_for_compensation'
      USING ERRCODE = '22004';
  END IF;

  -- 3. Concordance exacte entre le contexte transactionnel et l'utilisateur demandé
  IF v_ctx_uid_big <> p_user_id::BIGINT THEN
    RAISE EXCEPTION 'Refus d''autorisation : nkawari.auth_user_id (%) <> p_user_id (%)',
      v_ctx_uid_raw, p_user_id
      USING ERRCODE = '42501';
  END IF;

  -- 4. Bornes métier strictes des identifiants
  IF p_user_id <= 0 OR p_tx_id <= 0 THEN
    RAISE EXCEPTION 'Identifiants user_id/tx_id invalides dans fn_lock_transaction_for_compensation'
      USING ERRCODE = '23514';
  END IF;

  -- 5. Verrouillage exclusif et projection minimale (zéro écriture SQL)
  RETURN QUERY
  SELECT
    t.id,
    t.account_id,
    t.space_type,
    t.scope_id,
    t.personal_space_id,
    t.business_space_id,
    t.activity_id,
    t.direction,
    t.entry_kind,
    t.amount,
    t.currency,
    t.label,
    t.status,
    t.transfer_id,
    t.transfer_group_id,
    t.reversal_of_id
  FROM public.transactions AS t
  WHERE t.id = p_tx_id
    AND t.user_id = v_ctx_uid_big::INTEGER
  FOR UPDATE;
END;
$$;

ALTER FUNCTION public.fn_lock_transaction_for_compensation(INTEGER, INTEGER)
  OWNER TO ai_studio_admin;

REVOKE ALL ON FUNCTION public.fn_lock_transaction_for_compensation(INTEGER, INTEGER)
  FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.fn_lock_transaction_for_compensation(INTEGER, INTEGER)
  TO ai_studio_app_user;

-- =============================================================================
-- 2. POST-CONTRÔLE DE SÉCURITÉ, SIGNATURE, ACL ET MOINDRE PRIVILÈGE
-- =============================================================================
DO $$
DECLARE
  v_sig             CONSTANT TEXT := 'public.fn_lock_transaction_for_compensation(integer, integer)';
  v_expected_args   CONSTANT TEXT := 'p_user_id integer, p_tx_id integer';
  v_expected_result CONSTANT TEXT := 'TABLE(id integer, account_id integer, space_type text, scope_id integer, personal_space_id integer, business_space_id integer, activity_id integer, direction text, entry_kind text, amount numeric, currency text, label text, status text, transfer_id integer, transfer_group_id uuid, reversal_of_id integer)';
  v_proc            RECORD;
  v_bad_grantee     TEXT;
BEGIN
  SELECT
    p.oid,
    p.proowner,
    p.proacl,
    p.prosecdef,
    p.provolatile,
    p.proretset,
    pg_catalog.pg_get_userbyid(p.proowner) AS owner_name,
    p.proconfig,
    pg_catalog.pg_get_function_identity_arguments(p.oid) AS fn_args,
    pg_catalog.pg_get_function_result(p.oid) AS fn_result,
    pg_catalog.has_function_privilege('ai_studio_app_user', p.oid, 'EXECUTE') AS app_can_exec,
    pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') AS public_can_exec
  INTO v_proc
  FROM pg_catalog.pg_proc AS p
  WHERE p.oid = v_sig::regprocedure;

  IF NOT FOUND
     OR v_proc.prosecdef IS DISTINCT FROM TRUE
     OR v_proc.provolatile IS DISTINCT FROM 'v'
     OR v_proc.proretset IS DISTINCT FROM TRUE
     OR v_proc.owner_name IS DISTINCT FROM 'ai_studio_admin'
     OR v_proc.fn_args IS DISTINCT FROM v_expected_args
     OR v_proc.fn_result IS DISTINCT FROM v_expected_result
     OR NOT ('search_path=pg_catalog, pg_temp' = ANY(COALESCE(v_proc.proconfig, ARRAY[]::TEXT[])))
     OR v_proc.app_can_exec IS DISTINCT FROM TRUE
     OR v_proc.public_can_exec IS DISTINCT FROM FALSE THEN
    RAISE EXCEPTION 'Migration 006 post-contrôle : configuration sécurité/signature non conforme pour % (args=%, result=%)',
      v_sig, v_proc.fn_args, v_proc.fn_result;
  END IF;

  -- Vérification exhaustive de l'ACL : seuls ai_studio_admin (owner) et ai_studio_app_user autorisés
  SELECT CASE WHEN acl.grantee = 0 THEN 'PUBLIC' ELSE pg_catalog.pg_get_userbyid(acl.grantee) END
  INTO v_bad_grantee
  FROM pg_catalog.aclexplode(COALESCE(v_proc.proacl, pg_catalog.acldefault('f', v_proc.proowner))) AS acl
  WHERE acl.privilege_type = 'EXECUTE'
    AND acl.grantee NOT IN (
      v_proc.proowner,
      (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = 'ai_studio_app_user')
    )
  LIMIT 1;

  IF v_bad_grantee IS NOT NULL THEN
    RAISE EXCEPTION 'Migration 006 post-contrôle : rôle inattendu (%) détient EXECUTE sur %',
      v_bad_grantee, v_sig;
  END IF;

  -- Double contrôle final des privilèges interdits (table + colonnes + schémas)
  IF pg_catalog.has_table_privilege('ai_studio_app_user', 'public.transactions', 'UPDATE')
     OR pg_catalog.has_any_column_privilege('ai_studio_app_user', 'public.transactions', 'UPDATE')
     OR pg_catalog.has_table_privilege('ai_studio_app_user', 'public.transactions', 'DELETE')
     OR pg_catalog.has_table_privilege('ai_studio_app_user', 'public.transactions', 'TRUNCATE')
     OR pg_catalog.has_table_privilege('ai_studio_app_user', 'public.transactions', 'REFERENCES')
     OR pg_catalog.has_any_column_privilege('ai_studio_app_user', 'public.transactions', 'REFERENCES')
     OR pg_catalog.has_table_privilege('ai_studio_app_user', 'public.transactions', 'TRIGGER') THEN
    RAISE EXCEPTION 'Migration 006 post-contrôle : ai_studio_app_user détient un privilège interdit sur public.transactions';
  END IF;

  IF pg_catalog.has_schema_privilege('ai_studio_app_user', 'public', 'CREATE') THEN
    RAISE EXCEPTION 'Migration 006 post-contrôle : ai_studio_app_user détient CREATE sur public';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname = 'nkawari_internal') THEN
    IF pg_catalog.has_schema_privilege('ai_studio_app_user', 'nkawari_internal', 'USAGE')
       OR pg_catalog.has_schema_privilege('ai_studio_app_user', 'nkawari_internal', 'CREATE') THEN
      RAISE EXCEPTION 'Migration 006 post-contrôle : ai_studio_app_user accède à nkawari_internal';
    END IF;
  END IF;
END $$;

COMMIT;
