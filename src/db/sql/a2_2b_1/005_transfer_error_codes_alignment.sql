-- =============================================================================
-- NKA WARI — A2.2b-1 / LOT C-FIX-2 & C-FIX-3
-- FICHIER : src/db/sql/a2_2b_1/005_transfer_error_codes_alignment.sql
-- OBJET   : Alignement explicite des SQLSTATE métier et internes dans
--           public.fn_create_transfer_atomic() et
--           public.fn_allocate_document_reference()
-- CIBLE   : PostgreSQL 18.7 (sous rôle ai_studio_admin)
-- STATUT  : PRÉPARÉ POUR AUDIT — NE PAS EXÉCUTER SANS AUTORISATION EXPLICITE
-- =============================================================================
-- NOTES DE CONCEPTION :
--   1. Ordre d'exécution obligatoire :
--      000_preflight_readonly.sql -> 001_phase1_foundation.sql ->
--      002_phase2_backfill_and_constraints.sql -> 004_transfer_idempotency.sql ->
--      005_transfer_error_codes_alignment.sql.
--      Les scripts historiques 001, 002 et 004 ne sont pas modifiés.
--   2. Corrections d'alignement SQLSTATE documentées (sans affaiblissement) :
--      (a) Dans fn_create_transfer_atomic() :
--          - Contexte d'identité nkawari.auth_user_id ou p_user_id IS NULL /
--            discordant : conservation de ERRCODE = '42501' (identique à 001/004).
--          - Paramètres de transfert manquants/nuls ou IDs de comptes <= 0 :
--            ERRCODE = '23514' -> 'P0001' (erreur explicite d'appel RPC, sans
--            détournement du SQLSTATE 23514 réservé aux contraintes CHECK).
--          - Périmètre scope_id introuvable sur compte source ou destination :
--            ERRCODE = '23514' -> 'XX001' (anomalie interne de cohérence des
--            données, alignée avec les autres contrôles d'invariant XX001 et
--            mappée en HTTP 500 INTERNAL_ANOMALY).
--      (b) Dans fn_allocate_document_reference() :
--          - Paramètres obligatoires NULL (p_user_id, p_space_type, p_scope_id,
--            p_doc_type) : restauration stricte de la garde de la migration 001
--            levant ERRCODE = '22004' avant tout autre contrôle ou branchement
--            (y compris défense explicite IS NULL avant NOT IN contre la logique
--            trivaluée SQL).
--          - Année UTC hors plage [2000..9999] pour NW/TRF : alignement explicite
--            ERRCODE = '23514' (001) -> 'P0001' (cohérent avec
--            fn_create_transfer_atomic() et mappé en HTTP 400 USER_INPUT).
--          - Saturation du compteur à 999999 : conservation de ERRCODE = '23514'
--            avec attachement explicite CONSTRAINT = 'chk_document_counters_last_value',
--            SCHEMA = 'public', TABLE = 'document_counters' afin que la
--            classification applicative HTTP 409 repose sur le nom de
--            contrainte explicite plutôt que sur la détection textuelle.
-- =============================================================================

BEGIN;

-- =============================================================================
-- 0. PRÉCONTRÔLES DE VERSION, RÔLE, SOCLE ET DÉPENDANCE 004
-- =============================================================================
DO $$
DECLARE
  v_pg_ver_num   INTEGER;
  v_tbl          TEXT;
  v_alloc_oid    REGPROCEDURE;
  v_trf_oid      REGPROCEDURE;
  v_trf_func_def TEXT;
BEGIN
  v_pg_ver_num := pg_catalog.current_setting('server_version_num')::INTEGER;
  IF v_pg_ver_num < 180007 OR v_pg_ver_num >= 190000 THEN
    RAISE EXCEPTION 'Migration 005 : PostgreSQL 18.7 minimum requis dans la branche 18.x (server_version_num attendu dans [180007..189999], détecté: %, server_version_num=%)',
      pg_catalog.version(), v_pg_ver_num;
  END IF;

  IF CURRENT_USER <> 'ai_studio_admin' THEN
    RAISE EXCEPTION 'Migration 005 : doit être exécutée sous ai_studio_admin (actuel: %)',
      CURRENT_USER;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'ai_studio_app_user') THEN
    RAISE EXCEPTION 'Migration 005 : rôle ai_studio_app_user introuvable';
  END IF;

  IF pg_catalog.pg_has_role('ai_studio_app_user', 'ai_studio_admin', 'MEMBER')
     OR pg_catalog.pg_has_role('ai_studio_app_user', 'pg_write_all_data', 'MEMBER') THEN
    RAISE EXCEPTION 'Migration 005 sécurité : ai_studio_app_user ne doit pas détenir ai_studio_admin ni pg_write_all_data';
  END IF;

  -- Vérification de toutes les tables socle (Phase 1 & Phase 2)
  FOREACH v_tbl IN ARRAY ARRAY[
    'users',
    'personal_spaces',
    'business_spaces',
    'activities',
    'financial_accounts',
    'transactions',
    'document_counters',
    'transfers'
  ] LOOP
    IF NOT EXISTS (
      SELECT 1
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relname = v_tbl
        AND c.relkind IN ('r', 'p')
    ) THEN
      RAISE EXCEPTION 'Migration 005 : table socle public.% manquante (exécuter 001 et 002 au préalable)',
        v_tbl;
    END IF;
  END LOOP;

  -- Vérification de l'index unique d'idempotence sur public.transfers
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class c_idx
    JOIN pg_catalog.pg_namespace n ON n.oid = c_idx.relnamespace
    JOIN pg_catalog.pg_index ix ON ix.indexrelid = c_idx.oid
    JOIN pg_catalog.pg_class c_tbl ON c_tbl.oid = ix.indrelid
    WHERE n.nspname = 'public'
      AND c_tbl.relname = 'transfers'
      AND c_idx.relname = 'uq_transfers_transfer_group_id'
      AND ix.indisunique
      AND ix.indisvalid
  ) THEN
    RAISE EXCEPTION 'Migration 005 : index unique public.uq_transfers_transfer_group_id absent ou invalide';
  END IF;

  -- Vérification des protections Phase 2 (002_phase2_backfill_and_constraints.sql)
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger tg
    JOIN pg_catalog.pg_class c ON c.oid = tg.tgrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'transfers'
      AND tg.tgname = 'trg_transfers_block_direct_mutation'
      AND NOT tg.tgisinternal
  )
  OR NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint con
    JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'transactions'
      AND con.conname IN ('fk_tx_account_composite', 'fk_tx_transfer_composite')
      AND con.convalidated
    HAVING COUNT(*) = 2
  ) THEN
    RAISE EXCEPTION 'Migration 005 : prérequis Phase 2 (002_phase2_backfill_and_constraints.sql) absents ou incomplets';
  END IF;

  -- Vérification des fonctions cibles et de l'application préalable de 004_transfer_idempotency.sql
  SELECT to_regprocedure('public.fn_allocate_document_reference(integer, text, integer, text, timestamp with time zone)')
    INTO v_alloc_oid;
  IF v_alloc_oid IS NULL THEN
    RAISE EXCEPTION 'Migration 005 : fonction public.fn_allocate_document_reference introuvable (exécuter 001 au préalable)';
  END IF;

  SELECT to_regprocedure('public.fn_create_transfer_atomic(integer, integer, integer, numeric, text, uuid, timestamp with time zone)')
    INTO v_trf_oid;
  IF v_trf_oid IS NULL THEN
    RAISE EXCEPTION 'Migration 005 : fonction public.fn_create_transfer_atomic introuvable (exécuter 001 puis 004 au préalable)';
  END IF;

  v_trf_func_def := pg_catalog.pg_get_functiondef(v_trf_oid);
  IF pg_catalog.position('pg_advisory_xact_lock' IN v_trf_func_def) = 0
     OR pg_catalog.position('uq_transfers_transfer_group_id' IN v_trf_func_def) = 0 THEN
    RAISE EXCEPTION 'Migration 005 : la migration 004_transfer_idempotency.sql doit être appliquée avant la migration 005';
  END IF;
END $$;

-- =============================================================================
-- 1. ALIGNEMENT DE public.fn_allocate_document_reference() (GARDES NULL + CONTRAINTE)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.fn_allocate_document_reference(
  p_user_id     INTEGER,
  p_space_type  TEXT,
  p_scope_id    INTEGER,
  p_doc_type    TEXT,
  p_occurred_at TIMESTAMPTZ DEFAULT NULL
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_ctx_uid_raw       TEXT;
  v_ctx_uid_big       BIGINT;
  v_year              INTEGER;
  v_personal_space_id INTEGER;
  v_business_space_id INTEGER;
  v_next              INTEGER;
  v_candidate         TEXT;
BEGIN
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

  -- Restauration stricte des gardes NULL de la migration 001 (avant tout contrôle ou branchement)
  IF p_user_id IS NULL OR p_space_type IS NULL OR p_scope_id IS NULL OR p_doc_type IS NULL THEN
    RAISE EXCEPTION 'Paramètres NULL interdits dans fn_allocate_document_reference'
      USING ERRCODE = '22004';
  END IF;

  IF v_ctx_uid_big <> p_user_id::BIGINT THEN
    RAISE EXCEPTION 'Refus d''autorisation : nkawari.auth_user_id (%) <> p_user_id (%)',
      v_ctx_uid_raw, p_user_id
      USING ERRCODE = '42501';
  END IF;

  IF p_user_id <= 0 OR p_scope_id <= 0 THEN
    RAISE EXCEPTION 'Identifiants user_id/scope_id invalides' USING ERRCODE = '23514';
  END IF;
  IF p_space_type IS NULL OR p_space_type NOT IN ('PERSONAL', 'BUSINESS') THEN
    RAISE EXCEPTION 'space_type invalide (%)', p_space_type USING ERRCODE = '23514';
  END IF;
  IF p_doc_type IS NULL OR p_doc_type NOT IN ('NW', 'TRF', 'ACT') THEN
    RAISE EXCEPTION 'doc_type (%) exclu du périmètre A2.2b-1', p_doc_type USING ERRCODE = '23514';
  END IF;

  IF p_doc_type IN ('NW', 'TRF') THEN
    IF p_occurred_at IS NULL THEN
      RAISE EXCEPTION 'p_occurred_at obligatoire pour doc_type=%', p_doc_type USING ERRCODE = '22004';
    END IF;
    IF NOT pg_catalog.isfinite(p_occurred_at) THEN
      RAISE EXCEPTION 'p_occurred_at non fini interdit pour doc_type=%', p_doc_type USING ERRCODE = '23514';
    END IF;
    v_year := EXTRACT(YEAR FROM (p_occurred_at AT TIME ZONE 'UTC'))::INTEGER;
    IF v_year < 2000 OR v_year > 9999 THEN
      RAISE EXCEPTION 'Année UTC (%) hors plage [2000..9999]', v_year USING ERRCODE = 'P0001';
    END IF;
  ELSE
    IF p_space_type <> 'BUSINESS' THEN
      RAISE EXCEPTION 'Compteur ACT réservé aux espaces BUSINESS' USING ERRCODE = '23514';
    END IF;
    v_year := 0;
  END IF;

  IF p_space_type = 'PERSONAL' THEN
    PERFORM 1
    FROM public.personal_spaces ps
    WHERE ps.id = p_scope_id AND ps.user_id = p_user_id
    FOR KEY SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Espace personnel % introuvable ou non détenu par user_id=%', p_scope_id, p_user_id
        USING ERRCODE = '42501';
    END IF;
    v_personal_space_id := p_scope_id;
    v_business_space_id := NULL;
  ELSE
    PERFORM 1
    FROM public.business_spaces bs
    WHERE bs.id = p_scope_id AND bs.user_id = p_user_id
    FOR KEY SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Espace professionnel % introuvable ou non détenu par user_id=%', p_scope_id, p_user_id
        USING ERRCODE = '42501';
    END IF;
    v_personal_space_id := NULL;
    v_business_space_id := p_scope_id;
  END IF;

  LOOP
    INSERT INTO public.document_counters (
      user_id, space_type, scope_id, personal_space_id, business_space_id,
      doc_type, year, last_value, created_at, updated_at
    )
    VALUES (
      p_user_id, p_space_type, p_scope_id, v_personal_space_id, v_business_space_id,
      p_doc_type, v_year, 1, pg_catalog.now(), pg_catalog.now()
    )
    ON CONFLICT (user_id, space_type, scope_id, doc_type, year)
    DO UPDATE SET
      last_value = public.document_counters.last_value + 1,
      updated_at = pg_catalog.now()
    WHERE public.document_counters.last_value < 999999
    RETURNING public.document_counters.last_value INTO v_next;

    IF v_next IS NULL THEN
      RAISE EXCEPTION 'Plafond compteur 999999 atteint (user=%, space=%, scope=%, doc=%, year=%)',
        p_user_id, p_space_type, p_scope_id, p_doc_type, v_year
        USING ERRCODE = '23514',
              CONSTRAINT = 'chk_document_counters_last_value',
              SCHEMA = 'public',
              TABLE = 'document_counters';
    END IF;

    IF p_doc_type <> 'ACT' THEN
      RETURN p_doc_type || '-' || v_year::TEXT || '-' || pg_catalog.lpad(v_next::TEXT, 6, '0');
    END IF;

    v_candidate := 'ACT-' || pg_catalog.lpad(
      v_next::TEXT,
      GREATEST(2, pg_catalog.length(v_next::TEXT)),
      '0'
    );

    IF NOT EXISTS (
      SELECT 1
      FROM public.activities a
      WHERE a.business_space_id = p_scope_id
        AND pg_catalog.upper(pg_catalog.btrim(a.code)) = v_candidate
    ) THEN
      RETURN v_candidate;
    END IF;
  END LOOP;
END;
$$;

ALTER FUNCTION public.fn_allocate_document_reference(INTEGER, TEXT, INTEGER, TEXT, TIMESTAMPTZ)
  OWNER TO ai_studio_admin;
REVOKE ALL ON FUNCTION public.fn_allocate_document_reference(INTEGER, TEXT, INTEGER, TEXT, TIMESTAMPTZ) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_allocate_document_reference(INTEGER, TEXT, INTEGER, TEXT, TIMESTAMPTZ) TO ai_studio_app_user;

-- =============================================================================
-- 2. ALIGNEMENT DES ERREURS DE public.fn_create_transfer_atomic()
-- =============================================================================
CREATE OR REPLACE FUNCTION public.fn_create_transfer_atomic(
  p_user_id           INTEGER,
  p_source_account_id INTEGER,
  p_target_account_id INTEGER,
  p_amount            NUMERIC(18, 2),
  p_label             TEXT,
  p_transfer_group_id UUID,
  p_occurred_at       TIMESTAMPTZ DEFAULT pg_catalog.now()
)
RETURNS TABLE (
  transfer_id           INTEGER,
  transfer_group_id     UUID,
  transfer_reference    TEXT,
  debit_reference_code  TEXT,
  credit_reference_code TEXT,
  occurred_at           TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_ctx_uid_raw     TEXT;
  v_ctx_uid_big     BIGINT;
  v_occurred        TIMESTAMPTZ := COALESCE(p_occurred_at, pg_catalog.now());
  v_occurred_year   INTEGER;
  v_clean_label     TEXT;
  v_lock_key        BIGINT;
  v_existing_tr     public.transfers%ROWTYPE;
  v_existing_year   INTEGER;
  v_leg_stats       RECORD;
  v_debit_leg       public.transactions%ROWTYPE;
  v_credit_leg      public.transactions%ROWTYPE;
  v_src_acc         public.financial_accounts%ROWTYPE;
  v_dst_acc         public.financial_accounts%ROWTYPE;
  v_src_scope_id    INTEGER;
  v_dst_scope_id    INTEGER;
  v_balance         NUMERIC(18, 2);
  v_trf_ref         TEXT;
  v_debit_ref       TEXT;
  v_credit_ref      TEXT;
  v_trf_id          INTEGER;
  v_alloc_order     RECORD;
BEGIN
  -- 1. Contexte d'identité applicatif obligatoire
  v_ctx_uid_raw := pg_catalog.btrim(
    COALESCE(pg_catalog.current_setting('nkawari.auth_user_id', true), '')
  );
  IF v_ctx_uid_raw = '' OR v_ctx_uid_raw !~ '^[1-9][0-9]{0,9}$' THEN
    RAISE EXCEPTION 'Contexte d''identité nkawari.auth_user_id absent ou invalide'
      USING ERRCODE = '42501';
  END IF;

  v_ctx_uid_big := v_ctx_uid_raw::BIGINT;
  IF v_ctx_uid_big < 1 OR v_ctx_uid_big > 2147483647
     OR p_user_id IS NULL
     OR v_ctx_uid_big <> p_user_id::BIGINT THEN
    RAISE EXCEPTION 'Contexte d''identité nkawari.auth_user_id invalide ou discordant'
      USING ERRCODE = '42501';
  END IF;

  -- 2. Contrôles syntaxiques et métier de base des paramètres (P0001 explicite)
  IF p_source_account_id IS NULL
     OR p_target_account_id IS NULL
     OR p_transfer_group_id IS NULL THEN
    RAISE EXCEPTION 'Paramètres de transfert manquants ou nuls'
      USING ERRCODE = 'P0001';
  END IF;

  IF p_source_account_id <= 0 OR p_target_account_id <= 0 THEN
    RAISE EXCEPTION 'Identifiants de comptes de transfert invalides'
      USING ERRCODE = 'P0001';
  END IF;

  IF p_source_account_id = p_target_account_id THEN
    RAISE EXCEPTION 'Le compte source et le compte destination doivent être distincts'
      USING ERRCODE = 'P0001';
  END IF;

  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Le montant du transfert doit être strictement positif'
      USING ERRCODE = 'P0001';
  END IF;

  IF NOT pg_catalog.isfinite(v_occurred) THEN
    RAISE EXCEPTION 'Horodatage de transfert hors plage autorisée'
      USING ERRCODE = 'P0001';
  END IF;

  v_occurred_year := EXTRACT(YEAR FROM (v_occurred AT TIME ZONE 'UTC'))::INTEGER;
  IF v_occurred_year < 2000 OR v_occurred_year > 9999 THEN
    RAISE EXCEPTION 'Année UTC (%) hors plage autorisée [2000..9999]', v_occurred_year
      USING ERRCODE = 'P0001';
  END IF;

  v_clean_label := COALESCE(
    NULLIF(pg_catalog.btrim(p_label), ''),
    'Transfert interne entre comptes'
  );

  -- 3. NIVEAU 0 : pg_advisory_xact_lock sur p_transfer_group_id
  v_lock_key := pg_catalog.hashtextextended(
    'nkawari:fn_create_transfer_atomic:' || p_transfer_group_id::TEXT,
    0
  );
  PERFORM pg_catalog.pg_advisory_xact_lock(v_lock_key);

  -- 4. Recherche d'un transfert préexistant avec ce transfer_group_id
  SELECT *
  INTO v_existing_tr
  FROM public.transfers t
  WHERE t.transfer_group_id = p_transfer_group_id;

  IF FOUND THEN
    IF v_existing_tr.user_id IS DISTINCT FROM p_user_id THEN
      RAISE EXCEPTION 'Conflit d''idempotence : clé de transfert déjà utilisée'
        USING ERRCODE = '23505', CONSTRAINT = 'uq_transfers_transfer_group_id';
    END IF;

    IF v_existing_tr.source_account_id IS DISTINCT FROM p_source_account_id
       OR v_existing_tr.target_account_id IS DISTINCT FROM p_target_account_id
       OR v_existing_tr.amount IS DISTINCT FROM p_amount
       OR v_existing_tr.label IS DISTINCT FROM v_clean_label
       OR v_existing_tr.occurred_at IS DISTINCT FROM v_occurred THEN
      RAISE EXCEPTION 'Conflit d''idempotence : paramètres incompatibles avec l''opération existante'
        USING ERRCODE = '23505', CONSTRAINT = 'uq_transfers_transfer_group_id';
    END IF;

    SELECT * INTO v_src_acc
    FROM public.financial_accounts fa
    WHERE fa.id = v_existing_tr.source_account_id
      AND fa.user_id = p_user_id;

    SELECT * INTO v_dst_acc
    FROM public.financial_accounts fa
    WHERE fa.id = v_existing_tr.target_account_id
      AND fa.user_id = p_user_id;

    IF v_src_acc.id IS NULL
       OR v_dst_acc.id IS NULL
       OR v_src_acc.currency IS DISTINCT FROM v_existing_tr.currency
       OR v_dst_acc.currency IS DISTINCT FROM v_existing_tr.currency THEN
      RAISE EXCEPTION 'Anomalie interne lors du rejeu du transfert % : comptes ou devise incohérents',
        v_existing_tr.id
        USING ERRCODE = 'XX001';
    END IF;

    v_src_scope_id := COALESCE(
      v_src_acc.scope_id,
      CASE WHEN v_src_acc.space_type = 'PERSONAL' THEN v_src_acc.personal_space_id ELSE v_src_acc.business_space_id END
    );
    v_dst_scope_id := COALESCE(
      v_dst_acc.scope_id,
      CASE WHEN v_dst_acc.space_type = 'PERSONAL' THEN v_dst_acc.personal_space_id ELSE v_dst_acc.business_space_id END
    );

    v_existing_year := EXTRACT(YEAR FROM (v_existing_tr.occurred_at AT TIME ZONE 'UTC'))::INTEGER;
    IF v_existing_tr.amount IS NULL
       OR v_existing_tr.amount <= 0
       OR v_existing_tr.currency IS NULL
       OR v_existing_tr.reference_code IS NULL
       OR v_existing_tr.reference_code !~ '^TRF-[0-9]{4}-[0-9]{6}$'
       OR pg_catalog.substring(v_existing_tr.reference_code, 5, 4)::INTEGER IS DISTINCT FROM v_existing_year
       OR pg_catalog.substring(v_existing_tr.reference_code, 10, 6)::INTEGER < 1 THEN
      RAISE EXCEPTION 'Anomalie interne lors du rejeu du transfert % : en-tête transfers incomplet ou corrompu',
        v_existing_tr.id
        USING ERRCODE = 'XX001';
    END IF;

    SELECT
      COUNT(*)::INTEGER AS total_legs,
      COUNT(*) FILTER (WHERE tx.direction = 'DEBIT')::INTEGER AS total_debits,
      COUNT(*) FILTER (WHERE tx.direction = 'CREDIT')::INTEGER AS total_credits,
      COUNT(*) FILTER (
        WHERE tx.transfer_id IS DISTINCT FROM v_existing_tr.id
           OR tx.user_id IS DISTINCT FROM p_user_id
           OR tx.entry_kind IS DISTINCT FROM 'TRANSFER'
           OR tx.status IS DISTINCT FROM 'VALIDATED'
           OR tx.reversal_of_id IS NOT NULL
           OR tx.amount IS DISTINCT FROM v_existing_tr.amount
           OR tx.currency IS DISTINCT FROM v_existing_tr.currency
           OR tx.occurred_at IS DISTINCT FROM v_existing_tr.occurred_at
      )::INTEGER AS bad_rows
    INTO v_leg_stats
    FROM public.transactions tx
    WHERE tx.transfer_group_id = p_transfer_group_id;

    IF v_leg_stats.total_legs <> 2
       OR v_leg_stats.total_debits <> 1
       OR v_leg_stats.total_credits <> 1
       OR v_leg_stats.bad_rows > 0 THEN
      RAISE EXCEPTION 'Anomalie interne lors du rejeu du transfert % : écritures liées absentes ou incohérentes (legs=%, debits=%, credits=%, bad=%)',
        v_existing_tr.id,
        v_leg_stats.total_legs,
        v_leg_stats.total_debits,
        v_leg_stats.total_credits,
        v_leg_stats.bad_rows
        USING ERRCODE = 'XX001';
    END IF;

    SELECT * INTO v_debit_leg
    FROM public.transactions tx
    WHERE tx.transfer_group_id = p_transfer_group_id
      AND tx.direction = 'DEBIT';

    SELECT * INTO v_credit_leg
    FROM public.transactions tx
    WHERE tx.transfer_group_id = p_transfer_group_id
      AND tx.direction = 'CREDIT';

    IF v_debit_leg.account_id IS DISTINCT FROM v_existing_tr.source_account_id
       OR v_credit_leg.account_id IS DISTINCT FROM v_existing_tr.target_account_id
       OR v_debit_leg.reference_code IS NULL
       OR v_credit_leg.reference_code IS NULL
       OR v_debit_leg.reference_code !~ '^NW-[0-9]{4}-[0-9]{6}$'
       OR v_credit_leg.reference_code !~ '^NW-[0-9]{4}-[0-9]{6}$'
       OR pg_catalog.substring(v_debit_leg.reference_code, 4, 4)::INTEGER IS DISTINCT FROM v_existing_year
       OR pg_catalog.substring(v_credit_leg.reference_code, 4, 4)::INTEGER IS DISTINCT FROM v_existing_year
       OR pg_catalog.substring(v_debit_leg.reference_code, 9, 6)::INTEGER < 1
       OR pg_catalog.substring(v_credit_leg.reference_code, 9, 6)::INTEGER < 1
       OR (
         v_src_acc.space_type = v_dst_acc.space_type
         AND v_src_scope_id = v_dst_scope_id
         AND v_debit_leg.reference_code IS NOT DISTINCT FROM v_credit_leg.reference_code
       ) THEN
      RAISE EXCEPTION 'Anomalie interne lors du rejeu du transfert % : références ou comptes des écritures incohérents',
        v_existing_tr.id
        USING ERRCODE = 'XX001';
    END IF;

    RETURN QUERY SELECT
      v_existing_tr.id,
      v_existing_tr.transfer_group_id,
      v_existing_tr.reference_code,
      v_debit_leg.reference_code,
      v_credit_leg.reference_code,
      v_existing_tr.occurred_at;
    RETURN;
  END IF;

  -- 5. PREMIÈRE EXÉCUTION ATOMIQUE
  PERFORM fa.id
  FROM public.financial_accounts fa
  WHERE fa.id IN (p_source_account_id, p_target_account_id)
    AND fa.user_id = p_user_id
  ORDER BY fa.id ASC
  FOR UPDATE;

  SELECT * INTO v_src_acc
  FROM public.financial_accounts fa
  WHERE fa.id = p_source_account_id
    AND fa.user_id = p_user_id;

  SELECT * INTO v_dst_acc
  FROM public.financial_accounts fa
  WHERE fa.id = p_target_account_id
    AND fa.user_id = p_user_id;

  IF v_src_acc.id IS NULL OR v_dst_acc.id IS NULL THEN
    RAISE EXCEPTION 'Compte source ou destination introuvable ou inaccessible'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_src_acc.is_archived OR v_dst_acc.is_archived THEN
    RAISE EXCEPTION 'Un compte archivé ne peut pas participer à un transfert'
      USING ERRCODE = 'P0001';
  END IF;

  IF v_src_acc.currency <> v_dst_acc.currency THEN
    RAISE EXCEPTION 'Devises différentes (% vs %) interdites (Modèle A mono-devise)',
      v_src_acc.currency, v_dst_acc.currency
      USING ERRCODE = 'P0001';
  END IF;

  v_src_scope_id := COALESCE(
    v_src_acc.scope_id,
    CASE WHEN v_src_acc.space_type = 'PERSONAL' THEN v_src_acc.personal_space_id ELSE v_src_acc.business_space_id END
  );
  v_dst_scope_id := COALESCE(
    v_dst_acc.scope_id,
    CASE WHEN v_dst_acc.space_type = 'PERSONAL' THEN v_dst_acc.personal_space_id ELSE v_dst_acc.business_space_id END
  );

  -- Anomalie interne structurelle (XX001 -> HTTP 500 INTERNAL_ANOMALY)
  IF v_src_scope_id IS NULL OR v_dst_scope_id IS NULL THEN
    RAISE EXCEPTION 'Anomalie interne : périmètre scope_id introuvable sur compte source ou destination'
      USING ERRCODE = 'XX001';
  END IF;

  SELECT COALESCE(SUM(
    CASE
      WHEN tx.direction = 'CREDIT' THEN tx.amount
      WHEN tx.direction = 'DEBIT'  THEN -tx.amount
      ELSE 0
    END
  ), 0.00)::NUMERIC(18, 2)
  INTO v_balance
  FROM public.transactions tx
  WHERE tx.account_id = v_src_acc.id
    AND tx.user_id = p_user_id
    AND tx.status = 'VALIDATED';

  IF v_balance < p_amount THEN
    RAISE EXCEPTION 'Solde disponible insuffisant (% < %)', v_balance, p_amount
      USING ERRCODE = 'P0001';
  END IF;

  FOR v_alloc_order IN
    SELECT role_slot, space_type, scope_id, doc_type
    FROM (VALUES
      ('SRC_NW',  v_src_acc.space_type, v_src_scope_id, 'NW'),
      ('SRC_TRF', v_src_acc.space_type, v_src_scope_id, 'TRF'),
      ('DST_NW',  v_dst_acc.space_type, v_dst_scope_id, 'NW')
    ) AS items(role_slot, space_type, scope_id, doc_type)
    ORDER BY space_type ASC, scope_id ASC, doc_type ASC, role_slot ASC
  LOOP
    IF v_alloc_order.role_slot = 'SRC_NW' THEN
      v_debit_ref := public.fn_allocate_document_reference(
        p_user_id, v_alloc_order.space_type, v_alloc_order.scope_id, 'NW', v_occurred
      );
    ELSIF v_alloc_order.role_slot = 'SRC_TRF' THEN
      v_trf_ref := public.fn_allocate_document_reference(
        p_user_id, v_alloc_order.space_type, v_alloc_order.scope_id, 'TRF', v_occurred
      );
    ELSE
      v_credit_ref := public.fn_allocate_document_reference(
        p_user_id, v_alloc_order.space_type, v_alloc_order.scope_id, 'NW', v_occurred
      );
    END IF;
  END LOOP;

  INSERT INTO public.transfers (
    user_id, source_space_type, source_scope_id, source_personal_space_id, source_business_space_id,
    source_account_id, target_account_id, transfer_group_id, reference_code,
    amount, currency, label, occurred_at, created_at
  )
  VALUES (
    p_user_id, v_src_acc.space_type, v_src_scope_id, v_src_acc.personal_space_id, v_src_acc.business_space_id,
    v_src_acc.id, v_dst_acc.id, p_transfer_group_id, v_trf_ref,
    p_amount, v_src_acc.currency, v_clean_label, v_occurred, pg_catalog.now()
  )
  RETURNING id INTO v_trf_id;

  INSERT INTO public.transactions (
    user_id, account_id, space_type, scope_id, personal_space_id, business_space_id, activity_id,
    direction, entry_kind, amount, currency, category, label, channel, status,
    transfer_group_id, transfer_id, reference_code, occurred_at
  )
  VALUES
    (
      p_user_id, v_src_acc.id, v_src_acc.space_type, v_src_scope_id, v_src_acc.personal_space_id,
      v_src_acc.business_space_id, v_src_acc.activity_id, 'DEBIT', 'TRANSFER', p_amount, v_src_acc.currency,
      'Transfert interne', v_clean_label || ' (Sortie vers ' || v_dst_acc.name || ')', 'MANUAL', 'VALIDATED',
      p_transfer_group_id, v_trf_id, v_debit_ref, v_occurred
    ),
    (
      p_user_id, v_dst_acc.id, v_dst_acc.space_type, v_dst_scope_id, v_dst_acc.personal_space_id,
      v_dst_acc.business_space_id, v_dst_acc.activity_id, 'CREDIT', 'TRANSFER', p_amount, v_dst_acc.currency,
      'Transfert interne', v_clean_label || ' (Entrée depuis ' || v_src_acc.name || ')', 'MANUAL', 'VALIDATED',
      p_transfer_group_id, v_trf_id, v_credit_ref, v_occurred
    );

  RETURN QUERY SELECT v_trf_id, p_transfer_group_id, v_trf_ref, v_debit_ref, v_credit_ref, v_occurred;
END;
$$;

ALTER FUNCTION public.fn_create_transfer_atomic(INTEGER, INTEGER, INTEGER, NUMERIC, TEXT, UUID, TIMESTAMPTZ)
  OWNER TO ai_studio_admin;
REVOKE ALL ON FUNCTION public.fn_create_transfer_atomic(INTEGER, INTEGER, INTEGER, NUMERIC, TEXT, UUID, TIMESTAMPTZ) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_create_transfer_atomic(INTEGER, INTEGER, INTEGER, NUMERIC, TEXT, UUID, TIMESTAMPTZ) TO ai_studio_app_user;

-- =============================================================================
-- 3. POST-CONTRÔLE DE SÉCURITÉ DES FONCTIONS SECURITY DEFINER
-- =============================================================================
DO $$
DECLARE
  v_proc RECORD;
  v_sig  TEXT;
BEGIN
  FOREACH v_sig IN ARRAY ARRAY[
    'public.fn_allocate_document_reference(integer, text, integer, text, timestamp with time zone)',
    'public.fn_create_transfer_atomic(integer, integer, integer, numeric, text, uuid, timestamp with time zone)'
  ]
  LOOP
    SELECT
      p.prosecdef,
      pg_catalog.pg_get_userbyid(p.proowner) AS owner_name,
      p.proconfig,
      pg_catalog.has_function_privilege('ai_studio_app_user', p.oid, 'EXECUTE') AS app_can_exec,
      pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') AS public_can_exec
    INTO v_proc
    FROM pg_catalog.pg_proc p
    WHERE p.oid = v_sig::regprocedure;

    IF NOT FOUND
       OR v_proc.prosecdef IS DISTINCT FROM TRUE
       OR v_proc.owner_name IS DISTINCT FROM 'ai_studio_admin'
       OR NOT ('search_path=pg_catalog, pg_temp' = ANY(COALESCE(v_proc.proconfig, ARRAY[]::TEXT[])))
       OR v_proc.app_can_exec IS DISTINCT FROM TRUE
       OR v_proc.public_can_exec IS DISTINCT FROM FALSE THEN
      RAISE EXCEPTION 'Migration 005 post-contrôle : configuration sécurité non conforme pour %', v_sig;
    END IF;
  END LOOP;
END $$;

COMMIT;
