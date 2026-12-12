-- =============================================================================
-- NKA WARI — A2.2b-1 / LOT 0
-- FICHIER : src/db/sql/a2_2b_1/002_phase2_backfill_and_constraints.sql
-- OBJET   : Phase 2 — Précontrôles delta, backfill delta NW/TRF/ACT, NOT NULL,
--           CHECK stricts, FK ON DELETE RESTRICT, immuabilité transferts et
--           vérification différée des deux jambes
-- CIBLE   : PostgreSQL 18.7 (sous rôle ai_studio_admin)
-- STATUT  : CONSOLIDÉ OFFICIEL — NON EXÉCUTÉ (NE PAS EXÉCUTER AVANT A2.2b-2.3)
-- =============================================================================
-- CONDITION BLOQUANTE DE DÉPLOIEMENT :
--   Ne JAMAIS exécuter ce script tant que le lot applicatif A2.2b-2.3 (routes
--   spaces.router.ts, ledger.service.ts, ledger.router.ts) n'est pas déployé et
--   validé avec Phase 1. Après Phase 2, toute insertion sans scope_id,
--   reference_code, transfer_id ou GUC nkawari.auth_user_id échoue (23502/23514/42501).
--   Exécution dans une fenêtre atomique (gel bref des écritures) après snapshot vérifié.
-- =============================================================================

BEGIN;

-- =============================================================================
-- 0. PRÉREQUIS PHASE 1 & ÉTAT INITIAL PHASE 2
-- =============================================================================
DO $$
DECLARE
  v_pg_ver_num   INTEGER;
  v_tbl          TEXT;
  v_col          TEXT;
  v_parent       TEXT;
  v_spec         TEXT[];
  v_fk_count          INTEGER;
  v_fk_name           TEXT;
  v_fk_deltype        "char";
  v_fk_validated      BOOLEAN;
  v_fk_conkey         SMALLINT[];
  v_fk_confkey        SMALLINT[];
  v_fk_conkey_len     INTEGER;
  v_fk_confkey_len    INTEGER;
  v_col_attnum        SMALLINT;
  v_user_attnum       SMALLINT;
  v_parent_id_attnum  SMALLINT;
  v_parent_usr_attnum SMALLINT;
  v_tx_acc_attnum     SMALLINT;
  v_tx_uid_attnum     SMALLINT;
  v_tx_st_attnum      SMALLINT;
  v_tx_scope_attnum   SMALLINT;
  v_fa_id_attnum      SMALLINT;
  v_fa_uid_attnum     SMALLINT;
  v_fa_st_attnum      SMALLINT;
  v_fa_scope_attnum   SMALLINT;
BEGIN
  v_pg_ver_num := pg_catalog.current_setting('server_version_num')::INTEGER;
  IF v_pg_ver_num < 180007 OR v_pg_ver_num >= 190000 THEN
    RAISE EXCEPTION 'Phase 2 : PostgreSQL 18.7 minimum requis dans la branche 18.x (server_version_num attendu dans [180007..189999], détecté: %, server_version_num=%)',
      pg_catalog.version(), v_pg_ver_num;
  END IF;

  IF CURRENT_USER <> 'ai_studio_admin' THEN
    RAISE EXCEPTION 'Phase 2 : la migration doit être exécutée sous ai_studio_admin (actuel: %)',
      CURRENT_USER;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'ai_studio_app_user') THEN
    RAISE EXCEPTION 'Phase 2 : rôle ai_studio_app_user introuvable';
  END IF;
  IF pg_catalog.pg_has_role('ai_studio_app_user', 'ai_studio_admin', 'MEMBER')
     OR pg_catalog.pg_has_role('ai_studio_app_user', 'pg_write_all_data', 'MEMBER') THEN
    RAISE EXCEPTION 'Phase 2 sécurité : ai_studio_app_user ne doit pas détenir ai_studio_admin ni pg_write_all_data';
  END IF;

  -- Vérification stricte de la présence complète du socle Phase 1
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'document_counters'
  )
  OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'transfers'
  )
  OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'nkawari_internal' AND c.relname = 'activities_code_archive'
  ) THEN
    RAISE EXCEPTION 'Phase 2 : prérequis Phase 1 absents (document_counters, transfers ou archive ACT manquants)';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'financial_accounts'
      AND a.attname = 'scope_id' AND a.attnum > 0 AND NOT a.attisdropped
  )
  OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'transactions'
      AND a.attname = 'reference_code' AND a.attnum > 0 AND NOT a.attisdropped
  )
  OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'transactions'
      AND a.attname = 'transfer_id' AND a.attnum > 0 AND NOT a.attisdropped
  ) THEN
    RAISE EXCEPTION 'Phase 2 : colonnes de transition Phase 1 absentes sur financial_accounts/transactions';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN ('fn_allocate_document_reference', 'fn_create_transfer_atomic')
    GROUP BY n.nspname
    HAVING COUNT(DISTINCT p.proname) = 2
  ) THEN
    RAISE EXCEPTION 'Phase 2 : fonctions Phase 1 fn_allocate_document_reference / fn_create_transfer_atomic manquantes';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint con
    JOIN pg_catalog.pg_namespace n ON n.oid = con.connamespace
    WHERE n.nspname = 'public'
      AND con.conname IN (
        'chk_financial_accounts_space_scope',
        'chk_transactions_reference_strict',
        'chk_transactions_space_scope'
      )
  ) THEN
    RAISE EXCEPTION 'Phase 2 : contraintes strictes Phase 2 déjà présentes';
  END IF;

  -- Précontrôle bloquant : aucune des 4 relations user_id -> users(id) ne doit conserver ON DELETE CASCADE
  SELECT a.attnum INTO v_parent_id_attnum
  FROM pg_catalog.pg_attribute a
  JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'users' AND a.attname = 'id' AND a.attnum > 0 AND NOT a.attisdropped;

  IF v_parent_id_attnum IS NULL THEN
    RAISE EXCEPTION 'Phase 2 préflight FK user_id : colonne public.users.id introuvable';
  END IF;

  FOREACH v_tbl IN ARRAY ARRAY['personal_spaces', 'business_spaces', 'financial_accounts', 'transactions'] LOOP
    SELECT a.attnum INTO v_user_attnum
    FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = v_tbl AND a.attname = 'user_id' AND a.attnum > 0 AND NOT a.attisdropped;

    IF v_user_attnum IS NULL THEN
      RAISE EXCEPTION 'Phase 2 préflight FK user_id : colonne public.%.user_id introuvable', v_tbl;
    END IF;

    SELECT COUNT(*)::INTEGER
    INTO v_fk_count
    FROM pg_catalog.pg_constraint con
    JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_catalog.pg_class cp ON cp.oid = con.confrelid
    JOIN pg_catalog.pg_namespace np ON np.oid = cp.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = v_tbl
      AND np.nspname = 'public'
      AND cp.relname = 'users'
      AND con.contype = 'f'
      AND v_user_attnum = ANY(con.conkey::smallint[]);

    IF v_fk_count <> 1 THEN
      RAISE EXCEPTION 'Phase 2 préflight FK user_id : %.user_id -> users(id) doit avoir exactement 1 contrainte (trouvé: %)',
        v_tbl, v_fk_count;
    END IF;

    SELECT
      con.conname,
      con.confdeltype,
      con.convalidated,
      (
        SELECT pg_catalog.array_agg(a.attnum ORDER BY k.ord)
        FROM pg_catalog.unnest(con.conkey::smallint[]) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_catalog.pg_attribute a
          ON a.attrelid = con.conrelid AND a.attnum = k.attnum AND a.attnum > 0 AND NOT a.attisdropped
      ),
      (
        SELECT pg_catalog.array_agg(a.attnum ORDER BY k.ord)
        FROM pg_catalog.unnest(con.confkey::smallint[]) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_catalog.pg_attribute a
          ON a.attrelid = con.confrelid AND a.attnum = k.attnum AND a.attnum > 0 AND NOT a.attisdropped
      ),
      pg_catalog.cardinality(con.conkey),
      pg_catalog.cardinality(con.confkey)
    INTO v_fk_name, v_fk_deltype, v_fk_validated, v_fk_conkey, v_fk_confkey, v_fk_conkey_len, v_fk_confkey_len
    FROM pg_catalog.pg_constraint con
    JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_catalog.pg_class cp ON cp.oid = con.confrelid
    JOIN pg_catalog.pg_namespace np ON np.oid = cp.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = v_tbl
      AND np.nspname = 'public'
      AND cp.relname = 'users'
      AND con.contype = 'f'
      AND v_user_attnum = ANY(con.conkey::smallint[]);

    IF NOT v_fk_validated THEN
      RAISE EXCEPTION 'Phase 2 préflight FK user_id : la contrainte % (%.user_id) n''est pas validée', v_fk_name, v_tbl;
    END IF;
    IF pg_catalog.cardinality(v_fk_conkey) IS DISTINCT FROM v_fk_conkey_len
       OR pg_catalog.cardinality(v_fk_confkey) IS DISTINCT FROM v_fk_confkey_len
       OR v_fk_conkey IS DISTINCT FROM ARRAY[v_user_attnum]::SMALLINT[]
       OR v_fk_confkey IS DISTINCT FROM ARRAY[v_parent_id_attnum]::SMALLINT[] THEN
      RAISE EXCEPTION 'Phase 2 préflight FK user_id : structure invalide sur % (%.user_id -> users(id))',
        v_fk_name, v_tbl;
    END IF;
    IF v_fk_name <> v_tbl || '_user_id_users_id_fk' THEN
      RAISE EXCEPTION 'Phase 2 préflight FK user_id : nom de contrainte inattendu (%) sur %.user_id',
        v_fk_name, v_tbl;
    END IF;
    IF v_fk_deltype <> 'r' THEN
      RAISE EXCEPTION 'Phase 2 préflight FK user_id : la contrainte % (%.user_id) conserve confdeltype=% au lieu de ON DELETE RESTRICT (r)',
        v_fk_name, v_tbl, v_fk_deltype;
    END IF;
  END LOOP;

  -- Précontrôle bloquant : les 3 relations espaces doivent déjà être en ON DELETE RESTRICT dès la Phase 1
  -- Ordre topologique enfant -> parent harmonisé avec 000 et 001
  FOREACH v_spec SLICE 1 IN ARRAY ARRAY[
    ARRAY['transactions', 'business_space_id', 'business_spaces', 'fk_tx_business_restrict'],
    ARRAY['financial_accounts', 'business_space_id', 'business_spaces', 'fk_fa_business_restrict'],
    ARRAY['financial_accounts', 'personal_space_id', 'personal_spaces', 'fk_fa_personal_restrict']
  ] LOOP
    v_tbl    := v_spec[1];
    v_col    := v_spec[2];
    v_parent := v_spec[3];

    SELECT a.attnum INTO v_col_attnum
    FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = v_tbl AND a.attname = v_col AND a.attnum > 0 AND NOT a.attisdropped;

    SELECT a.attnum INTO v_user_attnum
    FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = v_tbl AND a.attname = 'user_id' AND a.attnum > 0 AND NOT a.attisdropped;

    SELECT a.attnum INTO v_parent_id_attnum
    FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = v_parent AND a.attname = 'id' AND a.attnum > 0 AND NOT a.attisdropped;

    SELECT a.attnum INTO v_parent_usr_attnum
    FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = v_parent AND a.attname = 'user_id' AND a.attnum > 0 AND NOT a.attisdropped;

    IF v_col_attnum IS NULL OR v_user_attnum IS NULL OR v_parent_id_attnum IS NULL OR v_parent_usr_attnum IS NULL THEN
      RAISE EXCEPTION 'Phase 2 préflight FK espace : colonne attendue introuvable sur %.% ou %',
        v_tbl, v_col, v_parent;
    END IF;

    SELECT COUNT(*)::INTEGER
    INTO v_fk_count
    FROM pg_catalog.pg_constraint con
    JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_catalog.pg_class cp ON cp.oid = con.confrelid
    JOIN pg_catalog.pg_namespace np ON np.oid = cp.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = v_tbl
      AND np.nspname = 'public'
      AND cp.relname = v_parent
      AND con.contype = 'f'
      AND v_col_attnum = ANY(con.conkey::smallint[]);

    IF v_fk_count <> 1 THEN
      RAISE EXCEPTION 'Phase 2 préflight FK espace : %.% -> % doit avoir exactement 1 contrainte identifiable (trouvé: %)',
        v_tbl, v_col, v_parent, v_fk_count;
    END IF;

    SELECT
      con.conname,
      con.confdeltype,
      con.convalidated,
      (
        SELECT pg_catalog.array_agg(a.attnum ORDER BY k.ord)
        FROM pg_catalog.unnest(con.conkey::smallint[]) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_catalog.pg_attribute a
          ON a.attrelid = con.conrelid AND a.attnum = k.attnum AND a.attnum > 0 AND NOT a.attisdropped
      ),
      (
        SELECT pg_catalog.array_agg(a.attnum ORDER BY k.ord)
        FROM pg_catalog.unnest(con.confkey::smallint[]) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_catalog.pg_attribute a
          ON a.attrelid = con.confrelid AND a.attnum = k.attnum AND a.attnum > 0 AND NOT a.attisdropped
      ),
      pg_catalog.cardinality(con.conkey),
      pg_catalog.cardinality(con.confkey)
    INTO v_fk_name, v_fk_deltype, v_fk_validated, v_fk_conkey, v_fk_confkey, v_fk_conkey_len, v_fk_confkey_len
    FROM pg_catalog.pg_constraint con
    JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_catalog.pg_class cp ON cp.oid = con.confrelid
    JOIN pg_catalog.pg_namespace np ON np.oid = cp.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = v_tbl
      AND np.nspname = 'public'
      AND cp.relname = v_parent
      AND con.contype = 'f'
      AND v_col_attnum = ANY(con.conkey::smallint[]);

    IF NOT v_fk_validated THEN
      RAISE EXCEPTION 'Phase 2 préflight FK espace : la contrainte % (%.%) n''est pas validée',
        v_fk_name, v_tbl, v_col;
    END IF;
    IF v_fk_deltype <> 'r' THEN
      RAISE EXCEPTION 'Phase 2 préflight FK espace : la contrainte % (%.%) conserve confdeltype=% au lieu de ON DELETE RESTRICT (r) — Phase 1 Lot 0.2 requise',
        v_fk_name, v_tbl, v_col, v_fk_deltype;
    END IF;
    IF pg_catalog.cardinality(v_fk_conkey) IS DISTINCT FROM v_fk_conkey_len
       OR pg_catalog.cardinality(v_fk_confkey) IS DISTINCT FROM v_fk_confkey_len
       OR NOT (
         (v_fk_conkey = ARRAY[v_col_attnum]::SMALLINT[]
          AND v_fk_confkey = ARRAY[v_parent_id_attnum]::SMALLINT[]
          AND v_fk_name IN (v_tbl || '_' || v_col || '_' || v_parent || '_id_fk', v_tbl || '_' || v_col || '_fkey'))
         OR
         (v_fk_conkey = ARRAY[v_col_attnum, v_user_attnum]::SMALLINT[]
          AND v_fk_confkey = ARRAY[v_parent_id_attnum, v_parent_usr_attnum]::SMALLINT[]
          AND v_fk_name = v_spec[4])
       ) THEN
      RAISE EXCEPTION 'Phase 2 préflight FK espace : structure ou nom de contrainte inattendu sur %.% (% ; conkey=%, confkey=%)',
        v_tbl, v_col, v_fk_name, v_fk_conkey, v_fk_confkey;
    END IF;
  END LOOP;

  -- Précontrôle bloquant : identification structurelle de la FK transactions.account_id -> financial_accounts(id)
  SELECT a.attnum INTO v_tx_acc_attnum
  FROM pg_catalog.pg_attribute a
  JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'transactions' AND a.attname = 'account_id' AND a.attnum > 0 AND NOT a.attisdropped;

  SELECT a.attnum INTO v_tx_uid_attnum
  FROM pg_catalog.pg_attribute a
  JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'transactions' AND a.attname = 'user_id' AND a.attnum > 0 AND NOT a.attisdropped;

  SELECT a.attnum INTO v_tx_st_attnum
  FROM pg_catalog.pg_attribute a
  JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'transactions' AND a.attname = 'space_type' AND a.attnum > 0 AND NOT a.attisdropped;

  SELECT a.attnum INTO v_tx_scope_attnum
  FROM pg_catalog.pg_attribute a
  JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'transactions' AND a.attname = 'scope_id' AND a.attnum > 0 AND NOT a.attisdropped;

  SELECT a.attnum INTO v_fa_id_attnum
  FROM pg_catalog.pg_attribute a
  JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'financial_accounts' AND a.attname = 'id' AND a.attnum > 0 AND NOT a.attisdropped;

  SELECT a.attnum INTO v_fa_uid_attnum
  FROM pg_catalog.pg_attribute a
  JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'financial_accounts' AND a.attname = 'user_id' AND a.attnum > 0 AND NOT a.attisdropped;

  SELECT a.attnum INTO v_fa_st_attnum
  FROM pg_catalog.pg_attribute a
  JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'financial_accounts' AND a.attname = 'space_type' AND a.attnum > 0 AND NOT a.attisdropped;

  SELECT a.attnum INTO v_fa_scope_attnum
  FROM pg_catalog.pg_attribute a
  JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'financial_accounts' AND a.attname = 'scope_id' AND a.attnum > 0 AND NOT a.attisdropped;

  IF v_tx_acc_attnum IS NULL OR v_tx_uid_attnum IS NULL OR v_tx_st_attnum IS NULL OR v_tx_scope_attnum IS NULL
     OR v_fa_id_attnum IS NULL OR v_fa_uid_attnum IS NULL OR v_fa_st_attnum IS NULL OR v_fa_scope_attnum IS NULL THEN
    RAISE EXCEPTION 'Phase 2 préflight FK account_id : colonne attendue introuvable sur public.transactions ou public.financial_accounts';
  END IF;

  SELECT COUNT(*)::INTEGER
  INTO v_fk_count
  FROM pg_catalog.pg_constraint con
  JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_catalog.pg_class cp ON cp.oid = con.confrelid
  JOIN pg_catalog.pg_namespace np ON np.oid = cp.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname = 'transactions'
    AND np.nspname = 'public'
    AND cp.relname = 'financial_accounts'
    AND con.contype = 'f'
    AND v_tx_acc_attnum = ANY(con.conkey::smallint[]);

  IF v_fk_count <> 1 THEN
    RAISE EXCEPTION 'Phase 2 préflight FK account_id : public.transactions.account_id -> public.financial_accounts doit avoir exactement 1 contrainte identifiable (trouvé: %)',
      v_fk_count;
  END IF;

  SELECT
    con.conname,
    con.confdeltype,
    con.convalidated,
    (
      SELECT pg_catalog.array_agg(a.attnum ORDER BY k.ord)
      FROM pg_catalog.unnest(con.conkey::smallint[]) WITH ORDINALITY AS k(attnum, ord)
      JOIN pg_catalog.pg_attribute a
        ON a.attrelid = con.conrelid AND a.attnum = k.attnum AND a.attnum > 0 AND NOT a.attisdropped
    ),
    (
      SELECT pg_catalog.array_agg(a.attnum ORDER BY k.ord)
      FROM pg_catalog.unnest(con.confkey::smallint[]) WITH ORDINALITY AS k(attnum, ord)
      JOIN pg_catalog.pg_attribute a
        ON a.attrelid = con.confrelid AND a.attnum = k.attnum AND a.attnum > 0 AND NOT a.attisdropped
    ),
    pg_catalog.cardinality(con.conkey),
    pg_catalog.cardinality(con.confkey)
  INTO v_fk_name, v_fk_deltype, v_fk_validated, v_fk_conkey, v_fk_confkey, v_fk_conkey_len, v_fk_confkey_len
  FROM pg_catalog.pg_constraint con
  JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_catalog.pg_class cp ON cp.oid = con.confrelid
  JOIN pg_catalog.pg_namespace np ON np.oid = cp.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname = 'transactions'
    AND np.nspname = 'public'
    AND cp.relname = 'financial_accounts'
    AND con.contype = 'f'
    AND v_tx_acc_attnum = ANY(con.conkey::smallint[]);

  IF NOT v_fk_validated THEN
    RAISE EXCEPTION 'Phase 2 préflight FK account_id : la contrainte % n''est pas validée', v_fk_name;
  END IF;
  IF v_fk_deltype <> 'r' THEN
    RAISE EXCEPTION 'Phase 2 préflight FK account_id : la contrainte % conserve confdeltype=% (ON DELETE RESTRICT requis)',
      v_fk_name, v_fk_deltype;
  END IF;
  IF pg_catalog.cardinality(v_fk_conkey) IS DISTINCT FROM v_fk_conkey_len
     OR pg_catalog.cardinality(v_fk_confkey) IS DISTINCT FROM v_fk_confkey_len
     OR NOT (
       (v_fk_conkey = ARRAY[v_tx_acc_attnum]::SMALLINT[]
        AND v_fk_confkey = ARRAY[v_fa_id_attnum]::SMALLINT[])
       OR
       (v_fk_conkey = ARRAY[v_tx_acc_attnum, v_tx_uid_attnum, v_tx_st_attnum, v_tx_scope_attnum]::SMALLINT[]
        AND v_fk_confkey = ARRAY[v_fa_id_attnum, v_fa_uid_attnum, v_fa_st_attnum, v_fa_scope_attnum]::SMALLINT[]
        AND v_fk_name = 'fk_tx_account_composite')
     ) THEN
    RAISE EXCEPTION 'Phase 2 préflight FK account_id : structure de colonnes inattendue sur % (conkey=%, confkey=%)',
      v_fk_name, v_fk_conkey, v_fk_confkey;
  END IF;
END $$;

-- =============================================================================
-- 1. PRÉCONTRÔLES DELTA BLOQUANTS (BLOC C) & BACKFILL DELTA (NW, TRF, ACT)
-- =============================================================================
DO $$
DECLARE
  v_bad              BIGINT;
  v_null_occurred    BIGINT;
  v_null_occ_no_ref  BIGINT;
  v_invalid_occ_year BIGINT;
  v_max_seq          BIGINT;
BEGIN
  -- 1.0a Détection collisions/anomalies ACT survenues entre Phase 1 et Phase 2
  SELECT COUNT(*) INTO v_bad
  FROM public.activities a
  LEFT JOIN public.business_spaces bs ON bs.id = a.business_space_id
  WHERE bs.id IS NULL
     OR a.code IS NULL
     OR pg_catalog.btrim(a.code) = ''
     OR pg_catalog.upper(pg_catalog.btrim(a.code)) !~ '^[A-Z0-9][A-Z0-9-]{0,14}[A-Z0-9]$'
     OR pg_catalog.upper(pg_catalog.btrim(a.code)) ~ '^ACT-0+$'
     OR pg_catalog.upper(pg_catalog.btrim(a.code)) ~ '^ACT-[0-9]$'
     OR pg_catalog.upper(pg_catalog.btrim(a.code)) ~ '^ACT-[0-9]{7,}$';
  IF v_bad > 0 THEN
    RAISE EXCEPTION 'Précontrôle delta ACT : % code(s) invalide(s) ou > 6 chiffres', v_bad;
  END IF;

  SELECT COUNT(*) INTO v_bad FROM (
    SELECT a.business_space_id, pg_catalog.upper(pg_catalog.btrim(a.code))
    FROM public.activities a
    GROUP BY a.business_space_id, pg_catalog.upper(pg_catalog.btrim(a.code))
    HAVING COUNT(*) > 1
  ) act_dup;
  IF v_bad > 0 THEN
    RAISE EXCEPTION 'Précontrôle delta ACT : % collision(s) après UPPER(BTRIM(code))', v_bad;
  END IF;

  SELECT COUNT(*) INTO v_bad
  FROM public.activities a
  WHERE pg_catalog.upper(pg_catalog.btrim(a.code)) = 'ACT-IMP'
    AND a.code <> 'ACT-IMP';
  IF v_bad > 0 THEN
    RAISE EXCEPTION 'Précontrôle delta ACT : % variante(s) non canonique(s) de ACT-IMP', v_bad;
  END IF;

  -- 1.0b Précontrôle comptes, transactions, occurred_at et UTC avant backfill delta
  SELECT COUNT(*) INTO v_bad
  FROM public.financial_accounts fa
  LEFT JOIN public.personal_spaces ps ON ps.id = fa.personal_space_id AND ps.user_id = fa.user_id
  LEFT JOIN public.business_spaces bs ON bs.id = fa.business_space_id AND bs.user_id = fa.user_id
  LEFT JOIN public.activities act     ON act.id = fa.activity_id AND act.business_space_id = fa.business_space_id
  WHERE fa.user_id IS NULL
     OR fa.space_type IS NULL
     OR fa.space_type NOT IN ('PERSONAL', 'BUSINESS')
     OR fa.currency IS NULL OR pg_catalog.btrim(fa.currency) = ''
     OR (fa.space_type = 'PERSONAL' AND (fa.personal_space_id IS NULL OR ps.id IS NULL OR fa.business_space_id IS NOT NULL OR fa.activity_id IS NOT NULL))
     OR (fa.space_type = 'BUSINESS' AND (fa.business_space_id IS NULL OR bs.id IS NULL OR fa.personal_space_id IS NOT NULL))
     OR (fa.activity_id IS NOT NULL AND act.id IS NULL);
  IF v_bad > 0 THEN
    RAISE EXCEPTION 'Précontrôle delta comptes : % compte(s) incohérent(s)', v_bad;
  END IF;

  SELECT
    COUNT(*),
    COUNT(*) FILTER (WHERE t.occurred_at IS NULL),
    COUNT(*) FILTER (WHERE t.occurred_at IS NULL AND t.reference_code IS NULL),
    COUNT(*) FILTER (WHERE
      t.occurred_at IS NOT NULL AND (
        CASE
          WHEN NOT pg_catalog.isfinite(t.occurred_at) THEN TRUE
          WHEN EXTRACT(YEAR FROM (t.occurred_at AT TIME ZONE 'UTC'))::INTEGER NOT BETWEEN 2000 AND 9999 THEN TRUE
          ELSE FALSE
        END
      )
    )
  INTO v_bad, v_null_occurred, v_null_occ_no_ref, v_invalid_occ_year
  FROM public.transactions t
  LEFT JOIN public.financial_accounts fa ON fa.id = t.account_id
  LEFT JOIN public.personal_spaces ps   ON ps.id = fa.personal_space_id AND ps.user_id = fa.user_id
  LEFT JOIN public.business_spaces bs   ON bs.id = fa.business_space_id AND bs.user_id = fa.user_id
  LEFT JOIN public.activities act       ON act.id = fa.activity_id AND act.business_space_id = fa.business_space_id
  WHERE t.occurred_at IS NULL
     OR (CASE
           WHEN t.occurred_at IS NULL THEN FALSE
           WHEN NOT pg_catalog.isfinite(t.occurred_at) THEN TRUE
           WHEN EXTRACT(YEAR FROM (t.occurred_at AT TIME ZONE 'UTC'))::INTEGER NOT BETWEEN 2000 AND 9999 THEN TRUE
           ELSE FALSE
         END)
     OR t.amount IS NULL OR t.amount <= 0
     OR t.currency IS NULL OR pg_catalog.btrim(t.currency) = ''
     OR t.user_id IS NULL
     OR t.account_id IS NULL
     OR t.space_type IS NULL OR fa.space_type IS NULL
     OR t.space_type NOT IN ('PERSONAL', 'BUSINESS')
     OR t.status IS NULL OR t.status NOT IN ('DRAFT', 'VALIDATED')
     OR t.entry_kind IS NULL
     OR t.direction IS NULL OR t.direction NOT IN ('DEBIT', 'CREDIT')
     OR t.label IS NULL OR pg_catalog.btrim(t.label) = ''
     OR (t.entry_kind = 'TRANSFER' AND t.transfer_group_id IS NULL)
     OR (t.entry_kind <> 'TRANSFER' AND t.transfer_group_id IS NOT NULL)
     OR fa.id IS NULL
     OR fa.user_id IS NULL
     OR t.user_id IS DISTINCT FROM fa.user_id
     OR t.space_type IS DISTINCT FROM fa.space_type
     OR t.business_space_id IS DISTINCT FROM fa.business_space_id
     OR t.activity_id IS DISTINCT FROM fa.activity_id
     OR t.currency IS DISTINCT FROM fa.currency
     OR (fa.space_type = 'PERSONAL' AND (ps.id IS NULL OR fa.business_space_id IS NOT NULL OR fa.activity_id IS NOT NULL))
     OR (fa.space_type = 'BUSINESS' AND (bs.id IS NULL OR fa.personal_space_id IS NOT NULL))
     OR (fa.activity_id IS NOT NULL AND act.id IS NULL);

  IF v_null_occurred > 0 THEN
    RAISE EXCEPTION
      'Précontrôle delta Phase 2 : % transaction(s) avec occurred_at IS NULL (dont % sans reference_code)',
      v_null_occurred, v_null_occ_no_ref;
  END IF;
  IF v_invalid_occ_year > 0 THEN
    RAISE EXCEPTION
      'Précontrôle delta Phase 2 : % transaction(s) avec occurred_at non fini ou année UTC hors [2000..9999]',
      v_invalid_occ_year;
  END IF;
  IF v_bad > 0 THEN
    RAISE EXCEPTION 'Précontrôle delta Phase 2 : % transaction(s) incohérente(s)', v_bad;
  END IF;

  -- 1.0c Vérification des références NW existantes et des transferts delta non encore liés
  SELECT COUNT(*) INTO v_bad
  FROM public.transactions t
  WHERE t.reference_code IS NOT NULL
    AND CASE
      WHEN t.occurred_at IS NULL THEN TRUE
      WHEN NOT pg_catalog.isfinite(t.occurred_at) THEN TRUE
      WHEN t.reference_code !~ '^NW-[0-9]{4}-[0-9]{6}$' THEN TRUE
      WHEN pg_catalog.substring(t.reference_code, 4, 4)::INTEGER NOT BETWEEN 2000 AND 9999 THEN TRUE
      WHEN pg_catalog.substring(t.reference_code, 9, 6)::INTEGER < 1 THEN TRUE
      WHEN pg_catalog.substring(t.reference_code, 4, 4)::INTEGER
           IS DISTINCT FROM EXTRACT(YEAR FROM (t.occurred_at AT TIME ZONE 'UTC'))::INTEGER THEN TRUE
      ELSE FALSE
    END;
  IF v_bad > 0 THEN
    RAISE EXCEPTION 'Précontrôle delta NW : % référence(s) existante(s) invalide(s)', v_bad;
  END IF;

  SELECT COUNT(*) INTO v_bad FROM (
    SELECT t.transfer_group_id
    FROM public.transactions t
    JOIN public.financial_accounts fa ON fa.id = t.account_id
    WHERE t.transfer_group_id IS NOT NULL
    GROUP BY t.transfer_group_id
    HAVING COUNT(*) <> 2
        OR COUNT(*) FILTER (WHERE t.direction = 'DEBIT') <> 1
        OR COUNT(*) FILTER (WHERE t.direction = 'CREDIT') <> 1
        OR BOOL_OR(t.occurred_at IS NULL OR NOT pg_catalog.isfinite(t.occurred_at)
                   OR t.amount IS NULL OR t.currency IS NULL
                   OR t.user_id IS NULL OR t.status IS NULL
                   OR t.entry_kind IS NULL OR t.direction IS NULL)
        OR COUNT(*) FILTER (WHERE t.status IS DISTINCT FROM 'VALIDATED' OR t.reversal_of_id IS NOT NULL) > 0
        OR MIN(t.user_id) IS DISTINCT FROM MAX(t.user_id)
        OR MIN(t.amount) IS DISTINCT FROM MAX(t.amount)
        OR MIN(t.currency) IS DISTINCT FROM MAX(t.currency)
        OR MIN(fa.currency) IS DISTINCT FROM MAX(fa.currency)
        OR MIN(t.currency) IS DISTINCT FROM MIN(fa.currency)
        OR MIN(t.account_id) IS NOT DISTINCT FROM MAX(t.account_id)
        OR MIN(t.occurred_at) IS DISTINCT FROM MAX(t.occurred_at)
        OR BOOL_OR(t.direction = 'DEBIT'  AND t.label LIKE '%(Entrée depuis %')
        OR BOOL_OR(t.direction = 'CREDIT' AND t.label LIKE '%(Sortie vers %')
        OR (
          COUNT(*) FILTER (WHERE t.reference_code IS NOT NULL) = 2
          AND MIN(t.space_type) IS NOT DISTINCT FROM MAX(t.space_type)
          AND MIN(COALESCE(fa.personal_space_id, fa.business_space_id))
              IS NOT DISTINCT FROM MAX(COALESCE(fa.personal_space_id, fa.business_space_id))
          AND MIN(t.reference_code) IS NOT DISTINCT FROM MAX(t.reference_code)
        )
  ) bad_trf;
  IF v_bad > 0 THEN
    RAISE EXCEPTION 'Précontrôle delta transferts : % groupe(s) invalide(s)', v_bad;
  END IF;

  -- 1.0d Capacité finale réelle NW (GREATEST(compteur, max existant) + manquants <= 999999)
  SELECT
    COUNT(*) FILTER (WHERE final_val > 999999),
    COALESCE(MAX(final_val), 0)
  INTO v_bad, v_max_seq
  FROM (
    SELECT
      GREATEST(
        COALESCE(MAX(dc.last_value), 0),
        COALESCE(MAX(
          CASE
            WHEN t.reference_code ~ '^NW-[0-9]{4}-[0-9]{6}$'
            THEN pg_catalog.substring(t.reference_code, 9, 6)::INTEGER
            ELSE 0
          END
        ), 0)
      ) + COUNT(*) FILTER (WHERE t.reference_code IS NULL) AS final_val
    FROM public.transactions t
    JOIN public.financial_accounts fa ON fa.id = t.account_id
    LEFT JOIN public.document_counters dc
      ON dc.user_id = t.user_id
     AND dc.space_type = t.space_type
     AND dc.scope_id = COALESCE(fa.personal_space_id, fa.business_space_id)
     AND dc.doc_type = 'NW'
     AND dc.year = EXTRACT(YEAR FROM (t.occurred_at AT TIME ZONE 'UTC'))::INTEGER
    GROUP BY
      t.user_id,
      t.space_type,
      COALESCE(fa.personal_space_id, fa.business_space_id),
      EXTRACT(YEAR FROM (t.occurred_at AT TIME ZONE 'UTC'))::INTEGER
  ) nw_delta_cap;
  IF v_bad > 0 OR v_max_seq > 999999 THEN
    RAISE EXCEPTION 'Précontrôle delta capacité NW dépassé : % compartiment(s) > 999999 (max=%)',
      v_bad, v_max_seq;
  END IF;

  -- 1.0e Capacité finale réelle TRF (GREATEST(compteur TRF, max existant transfers) + sans parent <= 999999)
  SELECT COALESCE(MAX(final_val), 0) INTO v_max_seq FROM (
    SELECT
      GREATEST(
        COALESCE(MAX(dc.last_value), 0),
        COALESCE(MAX(
          CASE
            WHEN tr.reference_code ~ '^TRF-[0-9]{4}-[0-9]{6}$'
            THEN pg_catalog.substring(tr.reference_code, 10, 6)::INTEGER
            ELSE 0
          END
        ), 0)
      ) + COUNT(*) FILTER (WHERE tr.id IS NULL) AS final_val
    FROM public.transactions deb
    JOIN public.financial_accounts fa_src ON fa_src.id = deb.account_id
    LEFT JOIN public.transfers tr ON tr.transfer_group_id = deb.transfer_group_id
    LEFT JOIN public.document_counters dc
      ON dc.user_id = deb.user_id
     AND dc.space_type = deb.space_type
     AND dc.scope_id = COALESCE(fa_src.personal_space_id, fa_src.business_space_id)
     AND dc.doc_type = 'TRF'
     AND dc.year = EXTRACT(YEAR FROM (deb.occurred_at AT TIME ZONE 'UTC'))::INTEGER
    WHERE deb.transfer_group_id IS NOT NULL
      AND deb.direction = 'DEBIT'
    GROUP BY
      deb.user_id,
      deb.space_type,
      COALESCE(fa_src.personal_space_id, fa_src.business_space_id),
      EXTRACT(YEAR FROM (deb.occurred_at AT TIME ZONE 'UTC'))::INTEGER
  ) trf_delta_cap;
  IF v_max_seq > 999999 THEN
    RAISE EXCEPTION 'Précontrôle delta capacité TRF dépassé (max=%)', v_max_seq;
  END IF;

  -- 1.0f Capacité finale ACT
  SELECT COALESCE(MAX(GREATEST(max_act_seq, act_cnt)), 0) INTO v_max_seq FROM (
    SELECT
      COUNT(*) AS act_cnt,
      COALESCE(MAX(
        CASE
          WHEN pg_catalog.upper(pg_catalog.btrim(a.code)) ~ '^ACT-[0-9]{2,6}$'
          THEN pg_catalog.substring(pg_catalog.upper(pg_catalog.btrim(a.code)), 5)::INTEGER
          ELSE 0
        END
      ), 0) AS max_act_seq
    FROM public.activities a
    GROUP BY a.business_space_id
  ) act_cap;
  IF v_max_seq > 999999 THEN
    RAISE EXCEPTION 'Précontrôle delta capacité ACT dépassé (max=%)', v_max_seq;
  END IF;
END $$;

-- 1.1 Backfill delta scope_id & personal_space_id sur comptes et transactions
UPDATE public.financial_accounts
SET scope_id = CASE
  WHEN space_type = 'PERSONAL' THEN personal_space_id
  ELSE business_space_id
END
WHERE scope_id IS NULL;

UPDATE public.transactions t
SET personal_space_id = fa.personal_space_id,
    scope_id          = fa.scope_id
FROM public.financial_accounts fa
WHERE fa.id = t.account_id
  AND (
    t.scope_id IS NULL
    OR (t.space_type = 'PERSONAL' AND t.personal_space_id IS NULL)
  );

-- 1.2 Backfill delta des transferts apparus entre Phase 1 et Phase 2
WITH delta_trf AS (
  SELECT
    deb.user_id,
    deb.space_type        AS source_space_type,
    deb.scope_id          AS source_scope_id,
    deb.personal_space_id AS source_personal_space_id,
    deb.business_space_id AS source_business_space_id,
    deb.account_id        AS source_account_id,
    crd.account_id        AS target_account_id,
    deb.transfer_group_id,
    deb.amount,
    deb.currency,
    deb.label,
    deb.occurred_at,
    EXTRACT(YEAR FROM (deb.occurred_at AT TIME ZONE 'UTC'))::INTEGER AS year_utc,
    ROW_NUMBER() OVER (
      PARTITION BY deb.user_id, deb.space_type, deb.scope_id,
                   EXTRACT(YEAR FROM (deb.occurred_at AT TIME ZONE 'UTC'))::INTEGER
      ORDER BY deb.occurred_at ASC, deb.transfer_group_id ASC
    ) AS rn
  FROM public.transactions deb
  JOIN public.transactions crd
    ON crd.transfer_group_id = deb.transfer_group_id
   AND crd.direction = 'CREDIT'
  LEFT JOIN public.transfers existing_tr
    ON existing_tr.transfer_group_id = deb.transfer_group_id
  WHERE deb.transfer_group_id IS NOT NULL
    AND deb.direction = 'DEBIT'
    AND existing_tr.id IS NULL
),
trf_existing_max AS (
  SELECT
    tr.user_id,
    tr.source_space_type,
    tr.source_scope_id,
    EXTRACT(YEAR FROM (tr.occurred_at AT TIME ZONE 'UTC'))::INTEGER AS year_utc,
    COALESCE(MAX(pg_catalog.substring(tr.reference_code, 10, 6)::INTEGER), 0) AS max_ref
  FROM public.transfers tr
  GROUP BY tr.user_id, tr.source_space_type, tr.source_scope_id,
           EXTRACT(YEAR FROM (tr.occurred_at AT TIME ZONE 'UTC'))::INTEGER
),
trf_bases AS (
  SELECT
    d.*,
    GREATEST(COALESCE(dc.last_value, 0), COALESCE(em.max_ref, 0)) + d.rn AS seq_no
  FROM delta_trf d
  LEFT JOIN public.document_counters dc
    ON dc.user_id = d.user_id
   AND dc.space_type = d.source_space_type
   AND dc.scope_id = d.source_scope_id
   AND dc.doc_type = 'TRF'
   AND dc.year = d.year_utc
  LEFT JOIN trf_existing_max em
    ON em.user_id = d.user_id
   AND em.source_space_type = d.source_space_type
   AND em.source_scope_id = d.source_scope_id
   AND em.year_utc = d.year_utc
)
INSERT INTO public.transfers (
  user_id, source_space_type, source_scope_id, source_personal_space_id, source_business_space_id,
  source_account_id, target_account_id, transfer_group_id, reference_code,
  amount, currency, label, occurred_at, created_at
)
SELECT
  user_id, source_space_type, source_scope_id, source_personal_space_id, source_business_space_id,
  source_account_id, target_account_id, transfer_group_id,
  'TRF-' || year_utc::TEXT || '-' || pg_catalog.lpad(seq_no::TEXT, 6, '0'),
  amount, currency, label, occurred_at, pg_catalog.now()
FROM trf_bases;

UPDATE public.transactions t
SET transfer_id = tr.id
FROM public.transfers tr
WHERE tr.transfer_group_id = t.transfer_group_id
  AND t.transfer_id IS NULL;

-- 1.3 Précontrôle scope/occurred_at/space_type avant backfill delta NW
DO $$
DECLARE
  v_bad BIGINT;
BEGIN
  SELECT COUNT(*) INTO v_bad
  FROM public.transactions t
  LEFT JOIN public.financial_accounts fa ON fa.id = t.account_id
  LEFT JOIN public.personal_spaces ps   ON ps.id = t.personal_space_id AND ps.user_id = t.user_id
  LEFT JOIN public.business_spaces bs   ON bs.id = t.business_space_id AND bs.user_id = t.user_id
  WHERE t.scope_id IS NULL
     OR t.occurred_at IS NULL
     OR NOT pg_catalog.isfinite(t.occurred_at)
     OR EXTRACT(YEAR FROM (t.occurred_at AT TIME ZONE 'UTC'))::INTEGER NOT BETWEEN 2000 AND 9999
     OR t.user_id IS NULL
     OR fa.id IS NULL
     OR fa.user_id IS NULL
     OR fa.scope_id IS NULL
     OR t.user_id IS DISTINCT FROM fa.user_id
     OR t.personal_space_id IS DISTINCT FROM fa.personal_space_id
     OR t.business_space_id IS DISTINCT FROM fa.business_space_id
     OR t.scope_id IS DISTINCT FROM fa.scope_id
     OR t.space_type IS NULL
     OR fa.space_type IS NULL
     OR t.space_type IS DISTINCT FROM fa.space_type
     OR t.space_type NOT IN ('PERSONAL', 'BUSINESS')
     OR (t.personal_space_id IS NOT NULL AND t.business_space_id IS NOT NULL)
     OR (t.personal_space_id IS NULL     AND t.business_space_id IS NULL)
     OR (t.space_type = 'PERSONAL' AND (
           t.personal_space_id IS NULL
        OR t.scope_id IS DISTINCT FROM t.personal_space_id
        OR t.business_space_id IS NOT NULL
        OR ps.id IS NULL
     ))
     OR (t.space_type = 'BUSINESS' AND (
           t.business_space_id IS NULL
        OR t.scope_id IS DISTINCT FROM t.business_space_id
        OR t.personal_space_id IS NOT NULL
        OR bs.id IS NULL
     ));

  IF v_bad > 0 THEN
    RAISE EXCEPTION 'Précontrôle delta pré-backfill NW Phase 2 : % transaction(s) incohérente(s)', v_bad;
  END IF;
END $$;

-- 1.4 Backfill delta des références NW sans collision avec compteurs/références existants
WITH delta_tx AS (
  SELECT
    t.id,
    t.user_id,
    t.space_type,
    t.scope_id,
    EXTRACT(YEAR FROM (t.occurred_at AT TIME ZONE 'UTC'))::INTEGER AS year_utc,
    ROW_NUMBER() OVER (
      PARTITION BY t.user_id, t.space_type, t.scope_id,
                   EXTRACT(YEAR FROM (t.occurred_at AT TIME ZONE 'UTC'))::INTEGER
      ORDER BY t.occurred_at ASC, t.id ASC
    ) AS rn
  FROM public.transactions t
  WHERE t.reference_code IS NULL
),
tx_existing_max AS (
  SELECT
    t.user_id,
    t.space_type,
    t.scope_id,
    EXTRACT(YEAR FROM (t.occurred_at AT TIME ZONE 'UTC'))::INTEGER AS year_utc,
    COALESCE(MAX(pg_catalog.substring(t.reference_code, 9, 6)::INTEGER), 0) AS max_ref
  FROM public.transactions t
  WHERE t.reference_code IS NOT NULL
  GROUP BY t.user_id, t.space_type, t.scope_id,
           EXTRACT(YEAR FROM (t.occurred_at AT TIME ZONE 'UTC'))::INTEGER
),
tx_bases AS (
  SELECT
    d.id,
    d.year_utc,
    GREATEST(COALESCE(dc.last_value, 0), COALESCE(em.max_ref, 0)) + d.rn AS seq_no
  FROM delta_tx d
  LEFT JOIN public.document_counters dc
    ON dc.user_id = d.user_id
   AND dc.space_type = d.space_type
   AND dc.scope_id = d.scope_id
   AND dc.doc_type = 'NW'
   AND dc.year = d.year_utc
  LEFT JOIN tx_existing_max em
    ON em.user_id = d.user_id
   AND em.space_type = d.space_type
   AND em.scope_id = d.scope_id
   AND em.year_utc = d.year_utc
)
UPDATE public.transactions t
SET reference_code = 'NW-' || b.year_utc::TEXT || '-' || pg_catalog.lpad(b.seq_no::TEXT, 6, '0')
FROM tx_bases b
WHERE t.id = b.id;

-- 1.5 Synchronisation des compteurs document_counters (NW, TRF, ACT)
INSERT INTO public.document_counters (
  user_id, space_type, scope_id, personal_space_id, business_space_id,
  doc_type, year, last_value, created_at, updated_at
)
SELECT
  t.user_id,
  t.space_type,
  t.scope_id,
  CASE WHEN t.space_type = 'PERSONAL' THEN t.scope_id ELSE NULL END,
  CASE WHEN t.space_type = 'BUSINESS' THEN t.scope_id ELSE NULL END,
  'NW',
  EXTRACT(YEAR FROM (t.occurred_at AT TIME ZONE 'UTC'))::INTEGER,
  MAX(pg_catalog.substring(t.reference_code, 9, 6)::INTEGER),
  pg_catalog.now(),
  pg_catalog.now()
FROM public.transactions t
GROUP BY t.user_id, t.space_type, t.scope_id,
         EXTRACT(YEAR FROM (t.occurred_at AT TIME ZONE 'UTC'))::INTEGER
ON CONFLICT (user_id, space_type, scope_id, doc_type, year)
DO UPDATE SET
  last_value = GREATEST(public.document_counters.last_value, EXCLUDED.last_value),
  updated_at = pg_catalog.now();

INSERT INTO public.document_counters (
  user_id, space_type, scope_id, personal_space_id, business_space_id,
  doc_type, year, last_value, created_at, updated_at
)
SELECT
  tr.user_id,
  tr.source_space_type,
  tr.source_scope_id,
  tr.source_personal_space_id,
  tr.source_business_space_id,
  'TRF',
  EXTRACT(YEAR FROM (tr.occurred_at AT TIME ZONE 'UTC'))::INTEGER,
  MAX(pg_catalog.substring(tr.reference_code, 10, 6)::INTEGER),
  pg_catalog.now(),
  pg_catalog.now()
FROM public.transfers tr
GROUP BY tr.user_id, tr.source_space_type, tr.source_scope_id,
         tr.source_personal_space_id, tr.source_business_space_id,
         EXTRACT(YEAR FROM (tr.occurred_at AT TIME ZONE 'UTC'))::INTEGER
ON CONFLICT (user_id, space_type, scope_id, doc_type, year)
DO UPDATE SET
  last_value = GREATEST(public.document_counters.last_value, EXCLUDED.last_value),
  updated_at = pg_catalog.now();

-- 1.6 Archive & backfill delta ACT (préserve ACT-IMP et codes personnalisés)
INSERT INTO nkawari_internal.activities_code_archive (
  activity_id, business_space_id, user_id, raw_code_before, normalized_code, archived_at
)
SELECT
  a.id,
  a.business_space_id,
  bs.user_id,
  a.code,
  pg_catalog.upper(pg_catalog.btrim(a.code)),
  pg_catalog.now()
FROM public.activities a
JOIN public.business_spaces bs ON bs.id = a.business_space_id
ON CONFLICT (activity_id) DO NOTHING;

UPDATE public.activities
SET code = pg_catalog.upper(pg_catalog.btrim(code))
WHERE code <> pg_catalog.upper(pg_catalog.btrim(code));

INSERT INTO public.document_counters (
  user_id, space_type, scope_id, personal_space_id, business_space_id,
  doc_type, year, last_value, created_at, updated_at
)
SELECT
  bs.user_id,
  'BUSINESS',
  bs.id,
  NULL,
  bs.id,
  'ACT',
  0,
  MAX(
    CASE
      WHEN a.code ~ '^ACT-[0-9]{2,}$'
       AND pg_catalog.length(pg_catalog.substring(a.code, 5)) <= 6
      THEN pg_catalog.substring(a.code, 5)::INTEGER
      ELSE 0
    END
  ),
  pg_catalog.now(),
  pg_catalog.now()
FROM public.business_spaces bs
JOIN public.activities a ON a.business_space_id = bs.id
GROUP BY bs.user_id, bs.id
HAVING MAX(
  CASE
    WHEN a.code ~ '^ACT-[0-9]{2,}$'
     AND pg_catalog.length(pg_catalog.substring(a.code, 5)) <= 6
    THEN pg_catalog.substring(a.code, 5)::INTEGER
    ELSE 0
  END
) > 0
ON CONFLICT (user_id, space_type, scope_id, doc_type, year)
DO UPDATE SET
  last_value = GREATEST(public.document_counters.last_value, EXCLUDED.last_value),
  updated_at = pg_catalog.now();

-- =============================================================================
-- 2. CONTRAINTES NOT NULL, CHECK STRICTES (GARDE CASE) & INDEX FINAUX
-- =============================================================================
ALTER TABLE public.financial_accounts
  ALTER COLUMN scope_id SET NOT NULL,
  ADD CONSTRAINT chk_financial_accounts_space_scope CHECK (
    (space_type = 'PERSONAL' AND personal_space_id IS NOT NULL AND scope_id = personal_space_id AND business_space_id IS NULL) OR
    (space_type = 'BUSINESS' AND business_space_id IS NOT NULL AND scope_id = business_space_id AND personal_space_id IS NULL)
  );

ALTER TABLE public.transactions
  ALTER COLUMN scope_id       SET NOT NULL,
  ALTER COLUMN reference_code SET NOT NULL,
  ALTER COLUMN occurred_at    SET NOT NULL,
  DROP CONSTRAINT IF EXISTS chk_transactions_reference_format_nullable,
  ADD CONSTRAINT chk_transactions_reference_strict CHECK (
    CASE
      WHEN occurred_at IS NULL OR reference_code IS NULL THEN FALSE
      WHEN NOT pg_catalog.isfinite(occurred_at) THEN FALSE
      WHEN reference_code !~ '^NW-[0-9]{4}-[0-9]{6}$' THEN FALSE
      WHEN pg_catalog.substring(reference_code, 4, 4)::INTEGER NOT BETWEEN 2000 AND 9999 THEN FALSE
      WHEN pg_catalog.substring(reference_code, 9, 6)::INTEGER < 1 THEN FALSE
      WHEN pg_catalog.substring(reference_code, 4, 4)::INTEGER
           = EXTRACT(YEAR FROM (occurred_at AT TIME ZONE 'UTC'))::INTEGER THEN TRUE
      ELSE FALSE
    END
  ),
  ADD CONSTRAINT chk_transactions_space_scope CHECK (
    (space_type = 'PERSONAL' AND personal_space_id IS NOT NULL AND scope_id = personal_space_id AND business_space_id IS NULL) OR
    (space_type = 'BUSINESS' AND business_space_id IS NOT NULL AND scope_id = business_space_id AND personal_space_id IS NULL)
  );

DO $$
DECLARE
  v_idx_rec  RECORD;
  v_idx_pred TEXT;
BEGIN
  -- 1. Index cible unifié uq_transactions_scope_reference_code (partiel WHERE reference_code IS NOT NULL)
  SELECT
    c_idx.oid, c_idx.relkind, c_tbl.relname AS table_name, am.amname AS am_name,
    ix.indisunique, ix.indisvalid, ix.indisready, ix.indnatts, ix.indnkeyatts,
    ix.indexprs IS NOT NULL AS has_exprs, ix.indpred IS NOT NULL AS has_pred,
    pg_catalog.pg_get_expr(ix.indpred, ix.indrelid) AS raw_pred,
    ARRAY(
      SELECT a.attname::TEXT
      FROM pg_catalog.unnest(ix.indkey::smallint[]) WITH ORDINALITY AS k(attnum, ord)
      LEFT JOIN pg_catalog.pg_attribute a ON a.attrelid = ix.indrelid AND a.attnum = k.attnum AND NOT a.attisdropped
      ORDER BY k.ord
    ) AS col_names,
    pg_catalog.pg_get_indexdef(c_idx.oid) AS index_def
  INTO v_idx_rec
  FROM pg_catalog.pg_class c_idx
  JOIN pg_catalog.pg_namespace n ON n.oid = c_idx.relnamespace
  LEFT JOIN pg_catalog.pg_index ix ON ix.indexrelid = c_idx.oid
  LEFT JOIN pg_catalog.pg_class c_tbl ON c_tbl.oid = ix.indrelid
  LEFT JOIN pg_catalog.pg_am am ON am.oid = c_idx.relam
  WHERE n.nspname = 'public' AND c_idx.relname = 'uq_transactions_scope_reference_code';

  IF NOT FOUND THEN
    EXECUTE $sql$
      CREATE UNIQUE INDEX uq_transactions_scope_reference_code
        ON public.transactions (user_id, space_type, scope_id, reference_code)
        WHERE reference_code IS NOT NULL
    $sql$;
  ELSE
    IF v_idx_rec.relkind NOT IN ('i', 'I') THEN
      RAISE EXCEPTION 'Phase 2 : public.uq_transactions_scope_reference_code existe mais n''est pas un index';
    END IF;
    v_idx_pred := CASE WHEN v_idx_rec.has_pred THEN pg_catalog.btrim(pg_catalog.regexp_replace(v_idx_rec.raw_pred, '\s+', ' ', 'g'), '() ') ELSE NULL END;
    IF v_idx_rec.table_name IS DISTINCT FROM 'transactions'
       OR v_idx_rec.am_name IS DISTINCT FROM 'btree'
       OR v_idx_rec.indisunique IS DISTINCT FROM TRUE
       OR v_idx_rec.indisvalid IS DISTINCT FROM TRUE
       OR v_idx_rec.indisready IS DISTINCT FROM TRUE
       OR v_idx_rec.indnatts IS DISTINCT FROM 4
       OR v_idx_rec.indnkeyatts IS DISTINCT FROM 4
       OR v_idx_rec.has_exprs IS DISTINCT FROM FALSE
       OR v_idx_rec.col_names IS DISTINCT FROM ARRAY['user_id', 'space_type', 'scope_id', 'reference_code']::TEXT[]
       OR v_idx_pred IS DISTINCT FROM 'reference_code IS NOT NULL' THEN
      RAISE EXCEPTION 'Phase 2 : définition divergente de public.uq_transactions_scope_reference_code (attendu UNIQUE partiel WHERE reference_code IS NOT NULL ; actuel: %)',
        COALESCE(v_idx_rec.index_def, '<inconnu>');
    END IF;
  END IF;

  -- 2. Index uq_transactions_transfer_group_direction (vérification structurelle avant création)
  SELECT
    c_idx.oid, c_idx.relkind, c_tbl.relname AS table_name, am.amname AS am_name,
    ix.indisunique, ix.indisvalid, ix.indisready, ix.indnatts, ix.indnkeyatts,
    ix.indexprs IS NOT NULL AS has_exprs, ix.indpred IS NOT NULL AS has_pred,
    pg_catalog.pg_get_expr(ix.indpred, ix.indrelid) AS raw_pred,
    ARRAY(
      SELECT a.attname::TEXT
      FROM pg_catalog.unnest(ix.indkey::smallint[]) WITH ORDINALITY AS k(attnum, ord)
      LEFT JOIN pg_catalog.pg_attribute a ON a.attrelid = ix.indrelid AND a.attnum = k.attnum AND NOT a.attisdropped
      ORDER BY k.ord
    ) AS col_names,
    pg_catalog.pg_get_indexdef(c_idx.oid) AS index_def
  INTO v_idx_rec
  FROM pg_catalog.pg_class c_idx
  JOIN pg_catalog.pg_namespace n ON n.oid = c_idx.relnamespace
  LEFT JOIN pg_catalog.pg_index ix ON ix.indexrelid = c_idx.oid
  LEFT JOIN pg_catalog.pg_class c_tbl ON c_tbl.oid = ix.indrelid
  LEFT JOIN pg_catalog.pg_am am ON am.oid = c_idx.relam
  WHERE n.nspname = 'public' AND c_idx.relname = 'uq_transactions_transfer_group_direction';

  IF NOT FOUND THEN
    EXECUTE $sql$
      CREATE UNIQUE INDEX uq_transactions_transfer_group_direction
        ON public.transactions (transfer_group_id, direction)
        WHERE transfer_group_id IS NOT NULL
    $sql$;
  ELSE
    IF v_idx_rec.relkind NOT IN ('i', 'I') THEN
      RAISE EXCEPTION 'Phase 2 : public.uq_transactions_transfer_group_direction existe mais n''est pas un index';
    END IF;
    v_idx_pred := CASE WHEN v_idx_rec.has_pred THEN pg_catalog.btrim(pg_catalog.regexp_replace(v_idx_rec.raw_pred, '\s+', ' ', 'g'), '() ') ELSE NULL END;
    IF v_idx_rec.table_name IS DISTINCT FROM 'transactions'
       OR v_idx_rec.am_name IS DISTINCT FROM 'btree'
       OR v_idx_rec.indisunique IS DISTINCT FROM TRUE
       OR v_idx_rec.indisvalid IS DISTINCT FROM TRUE
       OR v_idx_rec.indisready IS DISTINCT FROM TRUE
       OR v_idx_rec.indnatts IS DISTINCT FROM 2
       OR v_idx_rec.indnkeyatts IS DISTINCT FROM 2
       OR v_idx_rec.has_exprs IS DISTINCT FROM FALSE
       OR v_idx_rec.col_names IS DISTINCT FROM ARRAY['transfer_group_id', 'direction']::TEXT[]
       OR v_idx_pred IS DISTINCT FROM 'transfer_group_id IS NOT NULL' THEN
      RAISE EXCEPTION 'Phase 2 : définition divergente de public.uq_transactions_transfer_group_direction (attendu UNIQUE partiel WHERE transfer_group_id IS NOT NULL ; actuel: %)',
        COALESCE(v_idx_rec.index_def, '<inconnu>');
    END IF;
  END IF;
END $$;

-- =============================================================================
-- 3. CLÉS ÉTRANGÈRES COMPOSITES & PROTECTION ON DELETE RESTRICT
-- =============================================================================
-- 3a. Vérification structurelle et passage composite sans fenêtre non protégée
--     des 3 relations espaces (évite tout remplacement inutile si déjà conforme)
DO $$
DECLARE
  v_spec              TEXT[];
  v_tbl               TEXT;
  v_col               TEXT;
  v_parent            TEXT;
  v_p2_name           TEXT;
  v_p1_canonical      TEXT;
  v_p1_alt            TEXT;
  v_con_count         INTEGER;
  v_con_name          TEXT;
  v_deltype           "char";
  v_convalidated      BOOLEAN;
  v_conkey            SMALLINT[];
  v_confkey           SMALLINT[];
  v_conkey_len        INTEGER;
  v_confkey_len       INTEGER;
  v_col_attnum        SMALLINT;
  v_user_attnum       SMALLINT;
  v_parent_id_attnum  SMALLINT;
  v_parent_usr_attnum SMALLINT;
BEGIN
  FOREACH v_spec SLICE 1 IN ARRAY ARRAY[
    ARRAY['transactions', 'business_space_id', 'business_spaces', 'fk_tx_business_restrict'],
    ARRAY['financial_accounts', 'business_space_id', 'business_spaces', 'fk_fa_business_restrict'],
    ARRAY['financial_accounts', 'personal_space_id', 'personal_spaces', 'fk_fa_personal_restrict']
  ] LOOP
    v_tbl          := v_spec[1];
    v_col          := v_spec[2];
    v_parent       := v_spec[3];
    v_p2_name      := v_spec[4];
    v_p1_canonical := v_tbl || '_' || v_col || '_' || v_parent || '_id_fk';
    v_p1_alt       := v_tbl || '_' || v_col || '_fkey';

    SELECT a.attnum INTO v_col_attnum
    FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = v_tbl AND a.attname = v_col AND a.attnum > 0 AND NOT a.attisdropped;

    SELECT a.attnum INTO v_user_attnum
    FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = v_tbl AND a.attname = 'user_id' AND a.attnum > 0 AND NOT a.attisdropped;

    SELECT a.attnum INTO v_parent_id_attnum
    FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = v_parent AND a.attname = 'id' AND a.attnum > 0 AND NOT a.attisdropped;

    SELECT a.attnum INTO v_parent_usr_attnum
    FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = v_parent AND a.attname = 'user_id' AND a.attnum > 0 AND NOT a.attisdropped;

    IF v_col_attnum IS NULL OR v_user_attnum IS NULL OR v_parent_id_attnum IS NULL OR v_parent_usr_attnum IS NULL THEN
      RAISE EXCEPTION 'Phase 2 Étape 3 : colonne attendue introuvable sur %.% ou %', v_tbl, v_col, v_parent;
    END IF;

    SELECT COUNT(*)::INTEGER
    INTO v_con_count
    FROM pg_catalog.pg_constraint con
    JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_catalog.pg_class cp ON cp.oid = con.confrelid
    JOIN pg_catalog.pg_namespace np ON np.oid = cp.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = v_tbl
      AND np.nspname = 'public'
      AND cp.relname = v_parent
      AND con.contype = 'f'
      AND v_col_attnum = ANY(con.conkey::smallint[]);

    IF v_con_count <> 1 THEN
      RAISE EXCEPTION 'Phase 2 Étape 3 : contrainte FK absente ou ambiguë sur %.% -> % (trouvé: %)',
        v_tbl, v_col, v_parent, v_con_count;
    END IF;

    SELECT
      con.conname,
      con.confdeltype,
      con.convalidated,
      (
        SELECT pg_catalog.array_agg(a.attnum ORDER BY k.ord)
        FROM pg_catalog.unnest(con.conkey::smallint[]) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_catalog.pg_attribute a
          ON a.attrelid = con.conrelid AND a.attnum = k.attnum AND a.attnum > 0 AND NOT a.attisdropped
      ),
      (
        SELECT pg_catalog.array_agg(a.attnum ORDER BY k.ord)
        FROM pg_catalog.unnest(con.confkey::smallint[]) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_catalog.pg_attribute a
          ON a.attrelid = con.confrelid AND a.attnum = k.attnum AND a.attnum > 0 AND NOT a.attisdropped
      ),
      pg_catalog.cardinality(con.conkey),
      pg_catalog.cardinality(con.confkey)
    INTO v_con_name, v_deltype, v_convalidated, v_conkey, v_confkey, v_conkey_len, v_confkey_len
    FROM pg_catalog.pg_constraint con
    JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_catalog.pg_class cp ON cp.oid = con.confrelid
    JOIN pg_catalog.pg_namespace np ON np.oid = cp.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = v_tbl
      AND np.nspname = 'public'
      AND cp.relname = v_parent
      AND con.contype = 'f'
      AND v_col_attnum = ANY(con.conkey::smallint[]);

    IF v_deltype <> 'r' OR NOT v_convalidated THEN
      RAISE EXCEPTION 'Phase 2 Étape 3 : la contrainte % (%.%) doit déjà être validée et ON DELETE RESTRICT (deltype=%, validated=%)',
        v_con_name, v_tbl, v_col, v_deltype, v_convalidated;
    END IF;
    IF pg_catalog.cardinality(v_conkey) IS DISTINCT FROM v_conkey_len
       OR pg_catalog.cardinality(v_confkey) IS DISTINCT FROM v_confkey_len THEN
      RAISE EXCEPTION 'Phase 2 Étape 3 : colonne supprimée ou invalide référencée par % (%.%)',
        v_con_name, v_tbl, v_col;
    END IF;

    IF v_con_name = v_p2_name
       AND v_conkey = ARRAY[v_col_attnum, v_user_attnum]::SMALLINT[]
       AND v_confkey = ARRAY[v_parent_id_attnum, v_parent_usr_attnum]::SMALLINT[] THEN
      -- Déjà conforme en structure composite ON DELETE RESTRICT : aucun remplacement inutile
      NULL;
    ELSIF v_conkey = ARRAY[v_col_attnum]::SMALLINT[]
          AND v_confkey = ARRAY[v_parent_id_attnum]::SMALLINT[]
          AND v_con_name IN (v_p1_canonical, v_p1_alt) THEN
      -- Ajout de la contrainte composite ON DELETE RESTRICT AVANT suppression de la contrainte Phase 1 vérifiée
      EXECUTE pg_catalog.format(
        'ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (%I, user_id) REFERENCES public.%I(id, user_id) ON DELETE RESTRICT',
        v_tbl, v_p2_name, v_col, v_parent
      );
      EXECUTE pg_catalog.format('ALTER TABLE public.%I DROP CONSTRAINT %I', v_tbl, v_con_name);
    ELSE
      RAISE EXCEPTION 'Phase 2 Étape 3 : identité structurelle non conforme sur % (%.% ; conkey=%, confkey=%)',
        v_con_name, v_tbl, v_col, v_conkey, v_confkey;
    END IF;
  END LOOP;
END $$;

ALTER TABLE public.transfers
  ADD CONSTRAINT fk_transfers_user FOREIGN KEY (user_id)
    REFERENCES public.users(id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_transfers_src_personal FOREIGN KEY (source_personal_space_id, user_id)
    REFERENCES public.personal_spaces(id, user_id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_transfers_src_business FOREIGN KEY (source_business_space_id, user_id)
    REFERENCES public.business_spaces(id, user_id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_transfers_src_account FOREIGN KEY (source_account_id, user_id, source_space_type, source_scope_id)
    REFERENCES public.financial_accounts(id, user_id, space_type, scope_id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_transfers_dst_account FOREIGN KEY (target_account_id, user_id)
    REFERENCES public.financial_accounts(id, user_id) ON DELETE RESTRICT;

ALTER TABLE public.transactions
  ADD CONSTRAINT fk_tx_personal_restrict FOREIGN KEY (personal_space_id, user_id)
    REFERENCES public.personal_spaces(id, user_id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_tx_transfer_composite FOREIGN KEY (transfer_id, transfer_group_id, user_id)
    REFERENCES public.transfers(id, transfer_group_id, user_id) ON DELETE RESTRICT;

-- Remplacement structurel sans fenêtre non protégée de la FK transactions.account_id -> financial_accounts
DO $$
DECLARE
  v_con_count       INTEGER;
  v_con_name        TEXT;
  v_deltype         "char";
  v_convalidated    BOOLEAN;
  v_conkey          SMALLINT[];
  v_confkey         SMALLINT[];
  v_conkey_len      INTEGER;
  v_confkey_len     INTEGER;
  v_tx_acc_attnum   SMALLINT;
  v_tx_uid_attnum   SMALLINT;
  v_tx_st_attnum    SMALLINT;
  v_tx_scope_attnum SMALLINT;
  v_fa_id_attnum    SMALLINT;
  v_fa_uid_attnum   SMALLINT;
  v_fa_st_attnum    SMALLINT;
  v_fa_scope_attnum SMALLINT;
BEGIN
  SELECT a.attnum INTO v_tx_acc_attnum
  FROM pg_catalog.pg_attribute a
  JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'transactions' AND a.attname = 'account_id' AND a.attnum > 0 AND NOT a.attisdropped;

  SELECT a.attnum INTO v_tx_uid_attnum
  FROM pg_catalog.pg_attribute a
  JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'transactions' AND a.attname = 'user_id' AND a.attnum > 0 AND NOT a.attisdropped;

  SELECT a.attnum INTO v_tx_st_attnum
  FROM pg_catalog.pg_attribute a
  JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'transactions' AND a.attname = 'space_type' AND a.attnum > 0 AND NOT a.attisdropped;

  SELECT a.attnum INTO v_tx_scope_attnum
  FROM pg_catalog.pg_attribute a
  JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'transactions' AND a.attname = 'scope_id' AND a.attnum > 0 AND NOT a.attisdropped;

  SELECT a.attnum INTO v_fa_id_attnum
  FROM pg_catalog.pg_attribute a
  JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'financial_accounts' AND a.attname = 'id' AND a.attnum > 0 AND NOT a.attisdropped;

  SELECT a.attnum INTO v_fa_uid_attnum
  FROM pg_catalog.pg_attribute a
  JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'financial_accounts' AND a.attname = 'user_id' AND a.attnum > 0 AND NOT a.attisdropped;

  SELECT a.attnum INTO v_fa_st_attnum
  FROM pg_catalog.pg_attribute a
  JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'financial_accounts' AND a.attname = 'space_type' AND a.attnum > 0 AND NOT a.attisdropped;

  SELECT a.attnum INTO v_fa_scope_attnum
  FROM pg_catalog.pg_attribute a
  JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'financial_accounts' AND a.attname = 'scope_id' AND a.attnum > 0 AND NOT a.attisdropped;

  IF v_tx_acc_attnum IS NULL OR v_tx_uid_attnum IS NULL OR v_tx_st_attnum IS NULL OR v_tx_scope_attnum IS NULL
     OR v_fa_id_attnum IS NULL OR v_fa_uid_attnum IS NULL OR v_fa_st_attnum IS NULL OR v_fa_scope_attnum IS NULL THEN
    RAISE EXCEPTION 'Phase 2 Étape 3 : colonne attendue introuvable sur public.transactions ou public.financial_accounts';
  END IF;

  SELECT COUNT(*)::INTEGER
  INTO v_con_count
  FROM pg_catalog.pg_constraint con
  JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_catalog.pg_class cp ON cp.oid = con.confrelid
  JOIN pg_catalog.pg_namespace np ON np.oid = cp.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname = 'transactions'
    AND np.nspname = 'public'
    AND cp.relname = 'financial_accounts'
    AND con.contype = 'f'
    AND v_tx_acc_attnum = ANY(con.conkey::smallint[]);

  IF v_con_count <> 1 THEN
    RAISE EXCEPTION 'Phase 2 Étape 3 : FK transactions.account_id -> financial_accounts absente ou ambiguë (trouvé: %)',
      v_con_count;
  END IF;

  SELECT
    con.conname,
    con.confdeltype,
    con.convalidated,
    (
      SELECT pg_catalog.array_agg(a.attnum ORDER BY k.ord)
      FROM pg_catalog.unnest(con.conkey::smallint[]) WITH ORDINALITY AS k(attnum, ord)
      JOIN pg_catalog.pg_attribute a
        ON a.attrelid = con.conrelid AND a.attnum = k.attnum AND a.attnum > 0 AND NOT a.attisdropped
    ),
    (
      SELECT pg_catalog.array_agg(a.attnum ORDER BY k.ord)
      FROM pg_catalog.unnest(con.confkey::smallint[]) WITH ORDINALITY AS k(attnum, ord)
      JOIN pg_catalog.pg_attribute a
        ON a.attrelid = con.confrelid AND a.attnum = k.attnum AND a.attnum > 0 AND NOT a.attisdropped
    ),
    pg_catalog.cardinality(con.conkey),
    pg_catalog.cardinality(con.confkey)
  INTO v_con_name, v_deltype, v_convalidated, v_conkey, v_confkey, v_conkey_len, v_confkey_len
  FROM pg_catalog.pg_constraint con
  JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_catalog.pg_class cp ON cp.oid = con.confrelid
  JOIN pg_catalog.pg_namespace np ON np.oid = cp.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname = 'transactions'
    AND np.nspname = 'public'
    AND cp.relname = 'financial_accounts'
    AND con.contype = 'f'
    AND v_tx_acc_attnum = ANY(con.conkey::smallint[]);

  IF v_deltype <> 'r' OR NOT v_convalidated THEN
    RAISE EXCEPTION 'Phase 2 Étape 3 : la contrainte % (transactions.account_id) doit être validée et ON DELETE RESTRICT (deltype=%, validated=%)',
      v_con_name, v_deltype, v_convalidated;
  END IF;
  IF pg_catalog.cardinality(v_conkey) IS DISTINCT FROM v_conkey_len
     OR pg_catalog.cardinality(v_confkey) IS DISTINCT FROM v_confkey_len THEN
    RAISE EXCEPTION 'Phase 2 Étape 3 : colonne supprimée référencée par %', v_con_name;
  END IF;

  IF v_con_name = 'fk_tx_account_composite'
     AND v_conkey = ARRAY[v_tx_acc_attnum, v_tx_uid_attnum, v_tx_st_attnum, v_tx_scope_attnum]::SMALLINT[]
     AND v_confkey = ARRAY[v_fa_id_attnum, v_fa_uid_attnum, v_fa_st_attnum, v_fa_scope_attnum]::SMALLINT[] THEN
    NULL;
  ELSIF v_conkey = ARRAY[v_tx_acc_attnum]::SMALLINT[]
        AND v_confkey = ARRAY[v_fa_id_attnum]::SMALLINT[] THEN
    IF EXISTS (
      SELECT 1
      FROM pg_catalog.pg_constraint con
      JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relname = 'transactions'
        AND con.conname = 'fk_tx_account_composite'
    ) THEN
      RAISE EXCEPTION 'Phase 2 Étape 3 : fk_tx_account_composite existe déjà sur public.transactions';
    END IF;

    -- Ajout de la protection composite AVANT suppression de l'ancienne FK identifiée (aucune fenêtre sans protection)
    ALTER TABLE public.transactions
      ADD CONSTRAINT fk_tx_account_composite
      FOREIGN KEY (account_id, user_id, space_type, scope_id)
      REFERENCES public.financial_accounts (id, user_id, space_type, scope_id)
      ON DELETE RESTRICT;

    EXECUTE pg_catalog.format('ALTER TABLE public.transactions DROP CONSTRAINT %I', v_con_name);
  ELSE
    RAISE EXCEPTION 'Phase 2 Étape 3 : FK transactions.account_id structurellement non conforme (% ; conkey=%, confkey=%)',
      v_con_name, v_conkey, v_confkey;
  END IF;

  -- Assertion immédiate post-remplacement sur transactions.account_id
  SELECT COUNT(*)::INTEGER
  INTO v_con_count
  FROM pg_catalog.pg_constraint con
  JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_catalog.pg_class cp ON cp.oid = con.confrelid
  JOIN pg_catalog.pg_namespace np ON np.oid = cp.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname = 'transactions'
    AND np.nspname = 'public'
    AND cp.relname = 'financial_accounts'
    AND con.contype = 'f'
    AND v_tx_acc_attnum = ANY(con.conkey::smallint[]);

  IF v_con_count <> 1 THEN
    RAISE EXCEPTION 'Phase 2 Étape 3 post-contrôle : nombre de FK transactions.account_id invalide (count=%)', v_con_count;
  END IF;

  SELECT
    con.conname,
    con.confdeltype,
    con.convalidated,
    (
      SELECT pg_catalog.array_agg(a.attnum ORDER BY k.ord)
      FROM pg_catalog.unnest(con.conkey::smallint[]) WITH ORDINALITY AS k(attnum, ord)
      JOIN pg_catalog.pg_attribute a
        ON a.attrelid = con.conrelid AND a.attnum = k.attnum AND a.attnum > 0 AND NOT a.attisdropped
    ),
    (
      SELECT pg_catalog.array_agg(a.attnum ORDER BY k.ord)
      FROM pg_catalog.unnest(con.confkey::smallint[]) WITH ORDINALITY AS k(attnum, ord)
      JOIN pg_catalog.pg_attribute a
        ON a.attrelid = con.confrelid AND a.attnum = k.attnum AND a.attnum > 0 AND NOT a.attisdropped
    ),
    pg_catalog.cardinality(con.conkey),
    pg_catalog.cardinality(con.confkey)
  INTO v_con_name, v_deltype, v_convalidated, v_conkey, v_confkey, v_conkey_len, v_confkey_len
  FROM pg_catalog.pg_constraint con
  JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_catalog.pg_class cp ON cp.oid = con.confrelid
  JOIN pg_catalog.pg_namespace np ON np.oid = cp.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname = 'transactions'
    AND np.nspname = 'public'
    AND cp.relname = 'financial_accounts'
    AND con.contype = 'f'
    AND v_tx_acc_attnum = ANY(con.conkey::smallint[]);

  IF v_con_name <> 'fk_tx_account_composite'
     OR v_deltype <> 'r'
     OR NOT v_convalidated
     OR pg_catalog.cardinality(v_conkey) IS DISTINCT FROM v_conkey_len
     OR pg_catalog.cardinality(v_confkey) IS DISTINCT FROM v_confkey_len
     OR v_conkey IS DISTINCT FROM ARRAY[v_tx_acc_attnum, v_tx_uid_attnum, v_tx_st_attnum, v_tx_scope_attnum]::SMALLINT[]
     OR v_confkey IS DISTINCT FROM ARRAY[v_fa_id_attnum, v_fa_uid_attnum, v_fa_st_attnum, v_fa_scope_attnum]::SMALLINT[] THEN
    RAISE EXCEPTION 'Phase 2 Étape 3 post-contrôle : fk_tx_account_composite non conforme (name=%, deltype=%, validated=%, conkey=%, confkey=%)',
      v_con_name, v_deltype, v_convalidated, v_conkey, v_confkey;
  END IF;
END $$;

-- Contrôle explicite qu'aucune FK résiduelle non-RESTRICT ne subsiste et que les 4 relations espaces sont présentes
DO $$
DECLARE
  v_bad               BIGINT;
  v_spec              TEXT[];
  v_con_count         INTEGER;
  v_con_name          TEXT;
  v_deltype           "char";
  v_convalidated      BOOLEAN;
  v_conkey            SMALLINT[];
  v_confkey           SMALLINT[];
  v_conkey_len        INTEGER;
  v_confkey_len       INTEGER;
  v_col_attnum        SMALLINT;
  v_user_attnum       SMALLINT;
  v_parent_id_attnum  SMALLINT;
  v_parent_usr_attnum SMALLINT;
BEGIN
  SELECT COUNT(*) INTO v_bad
  FROM pg_catalog.pg_constraint con
  JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_catalog.pg_class cp ON cp.oid = con.confrelid
  JOIN pg_catalog.pg_namespace np ON np.oid = cp.relnamespace
  WHERE n.nspname = 'public'
    AND np.nspname = 'public'
    AND con.contype = 'f'
    AND (con.confdeltype <> 'r' OR NOT con.convalidated)
    AND (
      (c.relname = 'personal_spaces' AND cp.relname = 'users')
      OR (c.relname = 'business_spaces' AND cp.relname = 'users')
      OR (c.relname = 'financial_accounts' AND cp.relname IN ('users', 'personal_spaces', 'business_spaces'))
      OR (c.relname = 'transactions' AND cp.relname IN ('users', 'personal_spaces', 'business_spaces', 'financial_accounts', 'transfers'))
      OR (c.relname = 'transfers')
      OR (c.relname = 'document_counters')
    );
  IF v_bad > 0 THEN
    RAISE EXCEPTION 'Phase 2 : % clé(s) étrangère(s) non-RESTRICT ou non validée(s) détectée(s)', v_bad;
  END IF;

  FOREACH v_spec SLICE 1 IN ARRAY ARRAY[
    ARRAY['transactions', 'business_space_id', 'business_spaces', 'fk_tx_business_restrict'],
    ARRAY['transactions', 'personal_space_id', 'personal_spaces', 'fk_tx_personal_restrict'],
    ARRAY['financial_accounts', 'business_space_id', 'business_spaces', 'fk_fa_business_restrict'],
    ARRAY['financial_accounts', 'personal_space_id', 'personal_spaces', 'fk_fa_personal_restrict']
  ] LOOP
    SELECT a.attnum INTO v_col_attnum
    FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = v_spec[1] AND a.attname = v_spec[2] AND a.attnum > 0 AND NOT a.attisdropped;

    SELECT a.attnum INTO v_user_attnum
    FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = v_spec[1] AND a.attname = 'user_id' AND a.attnum > 0 AND NOT a.attisdropped;

    SELECT a.attnum INTO v_parent_id_attnum
    FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = v_spec[3] AND a.attname = 'id' AND a.attnum > 0 AND NOT a.attisdropped;

    SELECT a.attnum INTO v_parent_usr_attnum
    FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = v_spec[3] AND a.attname = 'user_id' AND a.attnum > 0 AND NOT a.attisdropped;

    SELECT COUNT(*)::INTEGER
    INTO v_con_count
    FROM pg_catalog.pg_constraint con
    JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_catalog.pg_class cp ON cp.oid = con.confrelid
    JOIN pg_catalog.pg_namespace np ON np.oid = cp.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = v_spec[1]
      AND np.nspname = 'public'
      AND cp.relname = v_spec[3]
      AND con.contype = 'f'
      AND v_col_attnum = ANY(con.conkey::smallint[]);

    IF v_con_count <> 1 THEN
      RAISE EXCEPTION 'Phase 2 Étape 3 assertion : contrainte finale %.% absente ou ambiguë (count=%)',
        v_spec[1], v_spec[2], v_con_count;
    END IF;

    SELECT
      con.conname,
      con.confdeltype,
      con.convalidated,
      (
        SELECT pg_catalog.array_agg(a.attnum ORDER BY k.ord)
        FROM pg_catalog.unnest(con.conkey::smallint[]) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_catalog.pg_attribute a
          ON a.attrelid = con.conrelid AND a.attnum = k.attnum AND a.attnum > 0 AND NOT a.attisdropped
      ),
      (
        SELECT pg_catalog.array_agg(a.attnum ORDER BY k.ord)
        FROM pg_catalog.unnest(con.confkey::smallint[]) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_catalog.pg_attribute a
          ON a.attrelid = con.confrelid AND a.attnum = k.attnum AND a.attnum > 0 AND NOT a.attisdropped
      ),
      pg_catalog.cardinality(con.conkey),
      pg_catalog.cardinality(con.confkey)
    INTO v_con_name, v_deltype, v_convalidated, v_conkey, v_confkey, v_conkey_len, v_confkey_len
    FROM pg_catalog.pg_constraint con
    JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_catalog.pg_class cp ON cp.oid = con.confrelid
    JOIN pg_catalog.pg_namespace np ON np.oid = cp.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = v_spec[1]
      AND np.nspname = 'public'
      AND cp.relname = v_spec[3]
      AND con.contype = 'f'
      AND v_col_attnum = ANY(con.conkey::smallint[]);

    IF v_con_name <> v_spec[4]
       OR v_deltype <> 'r'
       OR NOT v_convalidated
       OR pg_catalog.cardinality(v_conkey) IS DISTINCT FROM v_conkey_len
       OR pg_catalog.cardinality(v_confkey) IS DISTINCT FROM v_confkey_len
       OR v_conkey IS DISTINCT FROM ARRAY[v_col_attnum, v_user_attnum]::SMALLINT[]
       OR v_confkey IS DISTINCT FROM ARRAY[v_parent_id_attnum, v_parent_usr_attnum]::SMALLINT[] THEN
      RAISE EXCEPTION 'Phase 2 Étape 3 assertion : contrainte finale %.% non conforme (name=%, deltype=%, validated=%, conkey=%, confkey=%)',
        v_spec[1], v_spec[2], v_con_name, v_deltype, v_convalidated, v_conkey, v_confkey;
    END IF;
  END LOOP;
END $$;

-- =============================================================================
-- 4. BLOCAGE DES MUTATIONS DIRECTES SUR TRANSFERS & JAMBES TRANSFER
-- =============================================================================
CREATE OR REPLACE FUNCTION public.fn_block_direct_transfer_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'Modification ou suppression directe d''un transfert (%) interdite', OLD.id
    USING ERRCODE = 'P0001';
END;
$$;

ALTER FUNCTION public.fn_block_direct_transfer_mutation() OWNER TO ai_studio_admin;
DROP TRIGGER IF EXISTS trg_transfers_block_direct_mutation ON public.transfers;
CREATE TRIGGER trg_transfers_block_direct_mutation
  BEFORE UPDATE OR DELETE ON public.transfers
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_block_direct_transfer_mutation();

CREATE OR REPLACE FUNCTION public.fn_block_transfer_leg_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'Modification ou suppression directe d''une écriture de transfert (%) interdite', OLD.id
    USING ERRCODE = 'P0001';
END;
$$;

ALTER FUNCTION public.fn_block_transfer_leg_mutation() OWNER TO ai_studio_admin;
DROP TRIGGER IF EXISTS trg_transactions_block_transfer_leg_upd ON public.transactions;
CREATE TRIGGER trg_transactions_block_transfer_leg_upd
  BEFORE UPDATE ON public.transactions
  FOR EACH ROW
  WHEN (
    OLD.entry_kind = 'TRANSFER'
    OR OLD.transfer_group_id IS NOT NULL
    OR OLD.transfer_id IS NOT NULL
    OR NEW.entry_kind = 'TRANSFER'
    OR NEW.transfer_group_id IS NOT NULL
    OR NEW.transfer_id IS NOT NULL
  )
  EXECUTE FUNCTION public.fn_block_transfer_leg_mutation();

DROP TRIGGER IF EXISTS trg_transactions_block_transfer_leg_del ON public.transactions;
CREATE TRIGGER trg_transactions_block_transfer_leg_del
  BEFORE DELETE ON public.transactions
  FOR EACH ROW
  WHEN (
    OLD.entry_kind = 'TRANSFER'
    OR OLD.transfer_group_id IS NOT NULL
    OR OLD.transfer_id IS NOT NULL
  )
  EXECUTE FUNCTION public.fn_block_transfer_leg_mutation();

-- =============================================================================
-- 5. TRIGGER DIFFÉRÉ BILATÉRAL DES TRANSFERTS (2 JAMBES OBLIGATOIRES)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.fn_verify_transfer_two_legs()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_ctx_uid_raw  TEXT;
  v_ctx_uid_big  BIGINT;
  v_group_ids    UUID[] := ARRAY[]::UUID[];
  v_gid          UUID;
  v_parent_count INTEGER;
  v_tr           public.transfers%ROWTYPE;
  v_src_acc      public.financial_accounts%ROWTYPE;
  v_dst_acc      public.financial_accounts%ROWTYPE;
  v_legs         RECORD;
  v_debit_leg    public.transactions%ROWTYPE;
  v_credit_leg   public.transactions%ROWTYPE;
  v_orphan       INTEGER;
  v_trf_year     INTEGER;
  v_trf_matches  INTEGER;
  v_deb_year     INTEGER;
  v_crd_year     INTEGER;
BEGIN
  IF TG_WHEN IS DISTINCT FROM 'AFTER'
     OR TG_LEVEL IS DISTINCT FROM 'ROW'
     OR TG_TABLE_SCHEMA IS DISTINCT FROM 'public'
     OR TG_TABLE_NAME NOT IN ('transfers', 'transactions') THEN
    RAISE EXCEPTION 'Contexte de déclenchement invalide pour fn_verify_transfer_two_legs()'
      USING ERRCODE = '42501';
  END IF;

  IF TG_OP IN ('UPDATE', 'DELETE') AND OLD.transfer_group_id IS NOT NULL THEN
    v_group_ids := pg_catalog.array_append(v_group_ids, OLD.transfer_group_id);
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') AND NEW.transfer_group_id IS NOT NULL THEN
    v_group_ids := pg_catalog.array_append(v_group_ids, NEW.transfer_group_id);
  END IF;

  IF TG_TABLE_NAME = 'transactions' AND TG_OP IN ('INSERT', 'UPDATE') THEN
    IF NEW.entry_kind = 'TRANSFER' AND (NEW.transfer_group_id IS NULL OR NEW.transfer_id IS NULL) THEN
      RAISE EXCEPTION 'Transaction TRANSFER % sans transfer_group_id ou transfer_id', NEW.id
        USING ERRCODE = '23514';
    END IF;
    IF NEW.entry_kind IS DISTINCT FROM 'TRANSFER'
       AND (NEW.transfer_group_id IS NOT NULL OR NEW.transfer_id IS NOT NULL) THEN
      RAISE EXCEPTION 'Transaction % (%) ne doit pas référencer un transfert', NEW.id, NEW.entry_kind
        USING ERRCODE = '23514';
    END IF;
  END IF;

  -- Correctif PG 18 : déclaration explicite AS u(gid)
  FOR v_gid IN
    SELECT DISTINCT u.gid
    FROM pg_catalog.unnest(v_group_ids) AS u(gid)
    WHERE u.gid IS NOT NULL
  LOOP
    -- 1. Ordre canonique des verrous : financial_accounts -> transfers -> transactions
    PERFORM fa.id
    FROM public.financial_accounts fa
    WHERE fa.id IN (
      SELECT t.source_account_id FROM public.transfers t WHERE t.transfer_group_id = v_gid
      UNION
      SELECT t.target_account_id FROM public.transfers t WHERE t.transfer_group_id = v_gid
      UNION
      SELECT tx.account_id FROM public.transactions tx WHERE tx.transfer_group_id = v_gid
    )
    ORDER BY fa.id ASC
    FOR SHARE;

    SELECT COUNT(*)::INTEGER INTO v_parent_count
    FROM public.transfers t
    WHERE t.transfer_group_id = v_gid;

    IF v_parent_count > 1 THEN
      RAISE EXCEPTION 'Groupe de transfert % associé à % parents transfers (1 seul autorisé)',
        v_gid, v_parent_count
        USING ERRCODE = '23505';
    END IF;

    IF v_parent_count = 0 THEN
      SELECT COUNT(*)::INTEGER INTO v_orphan
      FROM public.transactions tx
      WHERE tx.transfer_group_id = v_gid;
      IF v_orphan > 0 THEN
        RAISE EXCEPTION 'Écritures orphelines (%) sans parent public.transfers pour groupe %',
          v_orphan, v_gid
          USING ERRCODE = '23503';
      END IF;
      CONTINUE;
    END IF;

    SELECT * INTO v_tr
    FROM public.transfers t
    WHERE t.transfer_group_id = v_gid
    FOR UPDATE;

    PERFORM tx.id
    FROM public.transactions tx
    WHERE tx.transfer_group_id = v_gid
    ORDER BY tx.id ASC
    FOR UPDATE;

    -- Refus explicite des NULL ou valeurs invalides sur le parent transfers
    IF v_tr.user_id IS NULL
       OR v_tr.source_account_id IS NULL
       OR v_tr.target_account_id IS NULL
       OR v_tr.amount IS NULL
       OR v_tr.amount <= 0
       OR v_tr.currency IS NULL
       OR v_tr.occurred_at IS NULL
       OR NOT pg_catalog.isfinite(v_tr.occurred_at) THEN
      RAISE EXCEPTION 'Transfert % : attribut(s) obligatoire(s) NULL ou invalide(s)', v_tr.id
        USING ERRCODE = '23514';
    END IF;

    -- Garde-fou de contexte applicatif si la session de connexion est ai_studio_app_user
    -- (ne constitue pas un mécanisme d'authentification cryptographique autonome)
    IF SESSION_USER = 'ai_studio_app_user' THEN
      v_ctx_uid_raw := pg_catalog.btrim(
        COALESCE(pg_catalog.current_setting('nkawari.auth_user_id', true), '')
      );
      IF v_ctx_uid_raw = '' OR v_ctx_uid_raw !~ '^[1-9][0-9]{0,9}$' THEN
        RAISE EXCEPTION 'Contexte d''identité applicatif nkawari.auth_user_id absent ou invalide pour le transfert %', v_tr.id
          USING ERRCODE = '42501';
      END IF;
      v_ctx_uid_big := v_ctx_uid_raw::BIGINT;
      IF v_ctx_uid_big < 1 OR v_ctx_uid_big > 2147483647 OR v_ctx_uid_big <> v_tr.user_id::BIGINT THEN
        RAISE EXCEPTION 'Contexte d''identité applicatif discordant pour le transfert %', v_tr.id
          USING ERRCODE = '42501';
      END IF;
    END IF;

    IF v_tr.source_account_id = v_tr.target_account_id THEN
      RAISE EXCEPTION 'Transfert % : comptes source et destination identiques (%)',
        v_tr.id, v_tr.source_account_id
        USING ERRCODE = '23514';
    END IF;

    SELECT * INTO v_src_acc FROM public.financial_accounts WHERE id = v_tr.source_account_id;
    SELECT * INTO v_dst_acc FROM public.financial_accounts WHERE id = v_tr.target_account_id;

    IF v_src_acc.id IS NULL OR v_dst_acc.id IS NULL THEN
      RAISE EXCEPTION 'Comptes source/destination introuvables pour transfert %', v_tr.id
        USING ERRCODE = '23514';
    END IF;

    IF v_src_acc.user_id IS NULL
       OR v_dst_acc.user_id IS NULL
       OR v_src_acc.user_id IS DISTINCT FROM v_tr.user_id
       OR v_dst_acc.user_id IS DISTINCT FROM v_tr.user_id THEN
      RAISE EXCEPTION 'Transfert % : compte source ou destination n''appartient pas à user_id %',
        v_tr.id, v_tr.user_id
        USING ERRCODE = '23514';
    END IF;

    IF v_src_acc.currency IS NULL
       OR v_dst_acc.currency IS NULL
       OR v_src_acc.currency IS DISTINCT FROM v_tr.currency
       OR v_dst_acc.currency IS DISTINCT FROM v_tr.currency THEN
      RAISE EXCEPTION 'Transfert % : devise incohérente (Modèle A mono-devise)', v_tr.id
        USING ERRCODE = '23514';
    END IF;

    IF v_src_acc.space_type IS NULL
       OR v_src_acc.space_type NOT IN ('PERSONAL', 'BUSINESS')
       OR v_src_acc.scope_id IS NULL
       OR (v_src_acc.space_type = 'PERSONAL' AND (
             v_src_acc.personal_space_id IS NULL
          OR v_src_acc.scope_id IS DISTINCT FROM v_src_acc.personal_space_id
          OR v_src_acc.business_space_id IS NOT NULL
       ))
       OR (v_src_acc.space_type = 'BUSINESS' AND (
             v_src_acc.business_space_id IS NULL
          OR v_src_acc.scope_id IS DISTINCT FROM v_src_acc.business_space_id
          OR v_src_acc.personal_space_id IS NOT NULL
       ))
       OR v_dst_acc.space_type IS NULL
       OR v_dst_acc.space_type NOT IN ('PERSONAL', 'BUSINESS')
       OR v_dst_acc.scope_id IS NULL
       OR (v_dst_acc.space_type = 'PERSONAL' AND (
             v_dst_acc.personal_space_id IS NULL
          OR v_dst_acc.scope_id IS DISTINCT FROM v_dst_acc.personal_space_id
          OR v_dst_acc.business_space_id IS NOT NULL
       ))
       OR (v_dst_acc.space_type = 'BUSINESS' AND (
             v_dst_acc.business_space_id IS NULL
          OR v_dst_acc.scope_id IS DISTINCT FROM v_dst_acc.business_space_id
          OR v_dst_acc.personal_space_id IS NOT NULL
       )) THEN
      RAISE EXCEPTION 'Transfert % : périmètre espace/scope invalide sur compte source ou destination',
        v_tr.id
        USING ERRCODE = '23514';
    END IF;

    IF v_tr.source_space_type IS DISTINCT FROM v_src_acc.space_type
       OR v_tr.source_scope_id IS DISTINCT FROM v_src_acc.scope_id
       OR v_tr.source_personal_space_id IS DISTINCT FROM v_src_acc.personal_space_id
       OR v_tr.source_business_space_id IS DISTINCT FROM v_src_acc.business_space_id THEN
      RAISE EXCEPTION 'Transfert % : périmètre source du parent transfers incohérent avec compte source %',
        v_tr.id, v_src_acc.id
        USING ERRCODE = '23514';
    END IF;

    -- Contrôle format TRF-YYYY-NNNNNN, année UTC et unicité (Correctifs PG 18.7 #1 et #3)
    v_trf_year := EXTRACT(YEAR FROM (v_tr.occurred_at AT TIME ZONE 'UTC'))::INTEGER;
    IF (
      CASE
        WHEN v_tr.reference_code IS NULL THEN TRUE
        WHEN v_tr.reference_code !~ '^TRF-[0-9]{4}-[0-9]{6}$' THEN TRUE
        WHEN pg_catalog.substring(v_tr.reference_code, 5, 4)::INTEGER NOT BETWEEN 2000 AND 9999 THEN TRUE
        WHEN pg_catalog.substring(v_tr.reference_code, 10, 6)::INTEGER < 1 THEN TRUE
        WHEN pg_catalog.substring(v_tr.reference_code, 5, 4)::INTEGER IS DISTINCT FROM v_trf_year THEN TRUE
        ELSE FALSE
      END
    ) THEN
      RAISE EXCEPTION 'Transfert % : référence TRF absente, invalide ou année UTC incohérente (%)',
        v_tr.id, v_tr.reference_code
        USING ERRCODE = '23514';
    END IF;

    SELECT COUNT(*)::INTEGER INTO v_trf_matches
    FROM public.transfers tr
    WHERE tr.user_id = v_tr.user_id
      AND tr.source_space_type = v_src_acc.space_type
      AND tr.source_scope_id = v_src_acc.scope_id
      AND EXTRACT(YEAR FROM (tr.occurred_at AT TIME ZONE 'UTC'))::INTEGER = v_trf_year
      AND tr.reference_code = v_tr.reference_code;

    IF v_trf_matches <> 1 THEN
      RAISE EXCEPTION 'Transfert % : collision de référence TRF % dans le périmètre source (matches=%)',
        v_tr.id, v_tr.reference_code, v_trf_matches
        USING ERRCODE = '23505';
    END IF;

    -- Contrôles NULL-safe stricts sur les deux jambes
    SELECT
      COUNT(*)::INTEGER AS total_legs,
      COUNT(*) FILTER (WHERE tx.direction = 'DEBIT')::INTEGER AS total_debits,
      COUNT(*) FILTER (WHERE tx.direction = 'CREDIT')::INTEGER AS total_credits,
      COUNT(*) FILTER (WHERE tx.direction = 'DEBIT'
                         AND tx.account_id IS NOT NULL
                         AND tx.account_id = v_tr.source_account_id)::INTEGER AS debit_src,
      COUNT(*) FILTER (WHERE tx.direction = 'CREDIT'
                         AND tx.account_id IS NOT NULL
                         AND tx.account_id = v_tr.target_account_id)::INTEGER AS credit_dst,
      COUNT(*) FILTER (WHERE tx.entry_kind IS DISTINCT FROM 'TRANSFER'
                          OR tx.transfer_id IS DISTINCT FROM v_tr.id
                          OR tx.account_id IS NULL
                          OR tx.direction IS NULL
                          OR tx.direction NOT IN ('DEBIT', 'CREDIT'))::INTEGER AS bad_link,
      COUNT(*) FILTER (WHERE tx.user_id IS NULL
                          OR tx.user_id IS DISTINCT FROM v_tr.user_id
                          OR tx.amount IS NULL
                          OR tx.amount IS DISTINCT FROM v_tr.amount
                          OR tx.currency IS NULL
                          OR tx.currency IS DISTINCT FROM v_tr.currency
                          OR tx.occurred_at IS NULL
                          OR tx.occurred_at IS DISTINCT FROM v_tr.occurred_at
                          OR tx.account_id IS NULL)::INTEGER AS bad_vals,
      COUNT(*) FILTER (WHERE tx.status IS NULL
                          OR tx.status IS DISTINCT FROM 'VALIDATED'
                          OR tx.reversal_of_id IS NOT NULL)::INTEGER AS bad_status
    INTO v_legs
    FROM public.transactions tx
    WHERE tx.transfer_group_id = v_gid;

    IF v_legs.total_legs <> 2
       OR v_legs.total_debits <> 1
       OR v_legs.total_credits <> 1
       OR v_legs.debit_src <> 1
       OR v_legs.credit_dst <> 1
       OR v_legs.bad_link > 0
       OR v_legs.bad_vals > 0
       OR v_legs.bad_status > 0 THEN
      RAISE EXCEPTION 'Intégrité transfert % (%) rompue (legs=%, debits=%, credits=%, bad_link=%, bad_vals=%, bad_status=%)',
        v_tr.id, v_gid, v_legs.total_legs, v_legs.total_debits, v_legs.total_credits,
        v_legs.bad_link, v_legs.bad_vals, v_legs.bad_status
        USING ERRCODE = '23514';
    END IF;

    SELECT * INTO v_debit_leg  FROM public.transactions WHERE transfer_group_id = v_gid AND direction = 'DEBIT';
    SELECT * INTO v_credit_leg FROM public.transactions WHERE transfer_group_id = v_gid AND direction = 'CREDIT';

    IF v_debit_leg.status IS DISTINCT FROM 'VALIDATED'
       OR v_credit_leg.status IS DISTINCT FROM 'VALIDATED'
       OR v_debit_leg.reversal_of_id IS NOT NULL
       OR v_credit_leg.reversal_of_id IS NOT NULL THEN
      RAISE EXCEPTION 'Transfert % : les deux jambes DEBIT/CREDIT doivent être VALIDATED avec reversal_of_id IS NULL',
        v_tr.id
        USING ERRCODE = '23514';
    END IF;

    IF v_debit_leg.account_id IS DISTINCT FROM v_tr.source_account_id
       OR v_credit_leg.account_id IS DISTINCT FROM v_tr.target_account_id
       OR v_debit_leg.user_id IS DISTINCT FROM v_tr.user_id
       OR v_credit_leg.user_id IS DISTINCT FROM v_tr.user_id
       OR v_debit_leg.space_type IS DISTINCT FROM v_src_acc.space_type
       OR v_debit_leg.scope_id IS DISTINCT FROM v_src_acc.scope_id
       OR v_debit_leg.personal_space_id IS DISTINCT FROM v_src_acc.personal_space_id
       OR v_debit_leg.business_space_id IS DISTINCT FROM v_src_acc.business_space_id
       OR v_credit_leg.space_type IS DISTINCT FROM v_dst_acc.space_type
       OR v_credit_leg.scope_id IS DISTINCT FROM v_dst_acc.scope_id
       OR v_credit_leg.personal_space_id IS DISTINCT FROM v_dst_acc.personal_space_id
       OR v_credit_leg.business_space_id IS DISTINCT FROM v_dst_acc.business_space_id THEN
      RAISE EXCEPTION 'Transfert % : incohérence compte/espace/scope des jambes DEBIT/CREDIT', v_tr.id
        USING ERRCODE = '23514';
    END IF;

    v_deb_year := EXTRACT(YEAR FROM (v_debit_leg.occurred_at AT TIME ZONE 'UTC'))::INTEGER;
    v_crd_year := EXTRACT(YEAR FROM (v_credit_leg.occurred_at AT TIME ZONE 'UTC'))::INTEGER;

    -- Correctifs PG 18.7 #1 (substring à virgules) et #3 (IF (CASE ... END) THEN)
    IF (
      CASE
        WHEN v_debit_leg.reference_code IS NULL THEN TRUE
        WHEN v_debit_leg.reference_code !~ '^NW-[0-9]{4}-[0-9]{6}$' THEN TRUE
        WHEN pg_catalog.substring(v_debit_leg.reference_code, 4, 4)::INTEGER NOT BETWEEN 2000 AND 9999 THEN TRUE
        WHEN pg_catalog.substring(v_debit_leg.reference_code, 9, 6)::INTEGER < 1 THEN TRUE
        WHEN pg_catalog.substring(v_debit_leg.reference_code, 4, 4)::INTEGER IS DISTINCT FROM v_deb_year THEN TRUE
        ELSE FALSE
      END
    ) OR (
      CASE
        WHEN v_credit_leg.reference_code IS NULL THEN TRUE
        WHEN v_credit_leg.reference_code !~ '^NW-[0-9]{4}-[0-9]{6}$' THEN TRUE
        WHEN pg_catalog.substring(v_credit_leg.reference_code, 4, 4)::INTEGER NOT BETWEEN 2000 AND 9999 THEN TRUE
        WHEN pg_catalog.substring(v_credit_leg.reference_code, 9, 6)::INTEGER < 1 THEN TRUE
        WHEN pg_catalog.substring(v_credit_leg.reference_code, 4, 4)::INTEGER IS DISTINCT FROM v_crd_year THEN TRUE
        ELSE FALSE
      END
    ) THEN
      RAISE EXCEPTION 'Transfert % : référence NW manquante, invalide ou désynchronisée avec occurred_at UTC', v_tr.id
        USING ERRCODE = '23514';
    END IF;

    -- Unicité de chaque référence NW dans son PROPRE périmètre (compatible inter-espaces)
    IF (
      SELECT COUNT(*) FROM public.transactions tx
      WHERE tx.user_id = v_debit_leg.user_id
        AND tx.space_type = v_debit_leg.space_type
        AND tx.scope_id = v_debit_leg.scope_id
        AND EXTRACT(YEAR FROM (tx.occurred_at AT TIME ZONE 'UTC'))::INTEGER = v_deb_year
        AND tx.reference_code = v_debit_leg.reference_code
    ) <> 1
    OR (
      SELECT COUNT(*) FROM public.transactions tx
      WHERE tx.user_id = v_credit_leg.user_id
        AND tx.space_type = v_credit_leg.space_type
        AND tx.scope_id = v_credit_leg.scope_id
        AND EXTRACT(YEAR FROM (tx.occurred_at AT TIME ZONE 'UTC'))::INTEGER = v_crd_year
        AND tx.reference_code = v_credit_leg.reference_code
    ) <> 1 THEN
      RAISE EXCEPTION 'Transfert % : collision de référence NW dans l''espace source ou destination', v_tr.id
        USING ERRCODE = '23505';
    END IF;
  END LOOP;

  RETURN NULL;
END;
$$;

ALTER FUNCTION public.fn_verify_transfer_two_legs() OWNER TO ai_studio_admin;
REVOKE ALL ON FUNCTION public.fn_verify_transfer_two_legs() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fn_verify_transfer_two_legs() FROM ai_studio_app_user;

DROP TRIGGER IF EXISTS trg_transfers_verify_two_legs ON public.transfers;
CREATE CONSTRAINT TRIGGER trg_transfers_verify_two_legs
  AFTER INSERT OR UPDATE OR DELETE ON public.transfers
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_verify_transfer_two_legs();

DROP TRIGGER IF EXISTS trg_transactions_verify_transfer_legs_ins ON public.transactions;
CREATE CONSTRAINT TRIGGER trg_transactions_verify_transfer_legs_ins
  AFTER INSERT ON public.transactions
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (NEW.transfer_group_id IS NOT NULL OR NEW.transfer_id IS NOT NULL OR NEW.entry_kind = 'TRANSFER')
  EXECUTE FUNCTION public.fn_verify_transfer_two_legs();

DROP TRIGGER IF EXISTS trg_transactions_verify_transfer_legs_upd ON public.transactions;
CREATE CONSTRAINT TRIGGER trg_transactions_verify_transfer_legs_upd
  AFTER UPDATE ON public.transactions
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (
    OLD.transfer_group_id IS NOT NULL
    OR OLD.transfer_id IS NOT NULL
    OR OLD.entry_kind = 'TRANSFER'
    OR NEW.transfer_group_id IS NOT NULL
    OR NEW.transfer_id IS NOT NULL
    OR NEW.entry_kind = 'TRANSFER'
  )
  EXECUTE FUNCTION public.fn_verify_transfer_two_legs();

DROP TRIGGER IF EXISTS trg_transactions_verify_transfer_legs_del ON public.transactions;
CREATE CONSTRAINT TRIGGER trg_transactions_verify_transfer_legs_del
  AFTER DELETE ON public.transactions
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (OLD.transfer_group_id IS NOT NULL OR OLD.transfer_id IS NOT NULL OR OLD.entry_kind = 'TRANSFER')
  EXECUTE FUNCTION public.fn_verify_transfer_two_legs();

-- =============================================================================
-- 6. VÉRIFICATION POST-BASCULE & STATISTIQUES
-- =============================================================================
DO $$
DECLARE
  v_bad               BIGINT;
  v_spec              TEXT[];
  v_con_count         INTEGER;
  v_con_name          TEXT;
  v_deltype           "char";
  v_convalidated      BOOLEAN;
  v_conkey            SMALLINT[];
  v_confkey           SMALLINT[];
  v_conkey_len        INTEGER;
  v_confkey_len       INTEGER;
  v_col_attnum        SMALLINT;
  v_user_attnum       SMALLINT;
  v_parent_id_attnum  SMALLINT;
  v_parent_usr_attnum SMALLINT;
  v_tx_acc_attnum     SMALLINT;
  v_tx_uid_attnum     SMALLINT;
  v_tx_st_attnum      SMALLINT;
  v_tx_scope_attnum   SMALLINT;
  v_fa_id_attnum      SMALLINT;
  v_fa_uid_attnum     SMALLINT;
  v_fa_st_attnum      SMALLINT;
  v_fa_scope_attnum   SMALLINT;
BEGIN
  SELECT COUNT(*) INTO v_bad
  FROM public.transactions
  WHERE scope_id IS NULL OR reference_code IS NULL OR occurred_at IS NULL;
  IF v_bad > 0 THEN
    RAISE EXCEPTION 'Phase 2 post-contrôle : % transaction(s) incomplète(s)', v_bad;
  END IF;

  SELECT COUNT(*) INTO v_bad
  FROM public.financial_accounts
  WHERE scope_id IS NULL;
  IF v_bad > 0 THEN
    RAISE EXCEPTION 'Phase 2 post-contrôle : % compte(s) sans scope_id', v_bad;
  END IF;

  SELECT COUNT(*) INTO v_bad
  FROM pg_catalog.pg_constraint con
  JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_catalog.pg_class cp ON cp.oid = con.confrelid
  JOIN pg_catalog.pg_namespace np ON np.oid = cp.relnamespace
  WHERE n.nspname = 'public'
    AND np.nspname = 'public'
    AND con.contype = 'f'
    AND (con.confdeltype <> 'r' OR NOT con.convalidated)
    AND (
      (c.relname = 'personal_spaces' AND cp.relname = 'users')
      OR (c.relname = 'business_spaces' AND cp.relname = 'users')
      OR (c.relname = 'financial_accounts' AND cp.relname IN ('users', 'personal_spaces', 'business_spaces'))
      OR (c.relname = 'transactions' AND cp.relname IN ('users', 'personal_spaces', 'business_spaces', 'financial_accounts', 'transfers'))
      OR (c.relname = 'transfers')
      OR (c.relname = 'document_counters')
    );
  IF v_bad > 0 THEN
    RAISE EXCEPTION 'Phase 2 post-contrôle : % clé(s) étrangère(s) non-RESTRICT ou non validée(s) détectée(s)', v_bad;
  END IF;

  FOREACH v_spec SLICE 1 IN ARRAY ARRAY[
    ARRAY['transactions', 'business_space_id', 'business_spaces', 'fk_tx_business_restrict'],
    ARRAY['transactions', 'personal_space_id', 'personal_spaces', 'fk_tx_personal_restrict'],
    ARRAY['financial_accounts', 'business_space_id', 'business_spaces', 'fk_fa_business_restrict'],
    ARRAY['financial_accounts', 'personal_space_id', 'personal_spaces', 'fk_fa_personal_restrict']
  ] LOOP
    SELECT a.attnum INTO v_col_attnum
    FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = v_spec[1] AND a.attname = v_spec[2] AND a.attnum > 0 AND NOT a.attisdropped;

    SELECT a.attnum INTO v_user_attnum
    FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = v_spec[1] AND a.attname = 'user_id' AND a.attnum > 0 AND NOT a.attisdropped;

    SELECT a.attnum INTO v_parent_id_attnum
    FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = v_spec[3] AND a.attname = 'id' AND a.attnum > 0 AND NOT a.attisdropped;

    SELECT a.attnum INTO v_parent_usr_attnum
    FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = v_spec[3] AND a.attname = 'user_id' AND a.attnum > 0 AND NOT a.attisdropped;

    SELECT COUNT(*)::INTEGER
    INTO v_con_count
    FROM pg_catalog.pg_constraint con
    JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_catalog.pg_class cp ON cp.oid = con.confrelid
    JOIN pg_catalog.pg_namespace np ON np.oid = cp.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = v_spec[1]
      AND np.nspname = 'public'
      AND cp.relname = v_spec[3]
      AND con.contype = 'f'
      AND v_col_attnum = ANY(con.conkey::smallint[]);

    IF v_con_count <> 1 THEN
      RAISE EXCEPTION 'Phase 2 post-contrôle : protection FK finale %.% absente ou ambiguë (count=%)',
        v_spec[1], v_spec[2], v_con_count;
    END IF;

    SELECT
      con.conname,
      con.confdeltype,
      con.convalidated,
      (
        SELECT pg_catalog.array_agg(a.attnum ORDER BY k.ord)
        FROM pg_catalog.unnest(con.conkey::smallint[]) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_catalog.pg_attribute a
          ON a.attrelid = con.conrelid AND a.attnum = k.attnum AND a.attnum > 0 AND NOT a.attisdropped
      ),
      (
        SELECT pg_catalog.array_agg(a.attnum ORDER BY k.ord)
        FROM pg_catalog.unnest(con.confkey::smallint[]) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_catalog.pg_attribute a
          ON a.attrelid = con.confrelid AND a.attnum = k.attnum AND a.attnum > 0 AND NOT a.attisdropped
      ),
      pg_catalog.cardinality(con.conkey),
      pg_catalog.cardinality(con.confkey)
    INTO v_con_name, v_deltype, v_convalidated, v_conkey, v_confkey, v_conkey_len, v_confkey_len
    FROM pg_catalog.pg_constraint con
    JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_catalog.pg_class cp ON cp.oid = con.confrelid
    JOIN pg_catalog.pg_namespace np ON np.oid = cp.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = v_spec[1]
      AND np.nspname = 'public'
      AND cp.relname = v_spec[3]
      AND con.contype = 'f'
      AND v_col_attnum = ANY(con.conkey::smallint[]);

    IF v_con_name <> v_spec[4]
       OR v_deltype <> 'r'
       OR NOT v_convalidated
       OR pg_catalog.cardinality(v_conkey) IS DISTINCT FROM v_conkey_len
       OR pg_catalog.cardinality(v_confkey) IS DISTINCT FROM v_confkey_len
       OR v_conkey IS DISTINCT FROM ARRAY[v_col_attnum, v_user_attnum]::SMALLINT[]
       OR v_confkey IS DISTINCT FROM ARRAY[v_parent_id_attnum, v_parent_usr_attnum]::SMALLINT[] THEN
      RAISE EXCEPTION 'Phase 2 post-contrôle : protection FK finale %.% non conforme (name=%, deltype=%, validated=%, conkey=%, confkey=%)',
        v_spec[1], v_spec[2], v_con_name, v_deltype, v_convalidated, v_conkey, v_confkey;
    END IF;
  END LOOP;

  -- Vérification finale structurelle de fk_tx_account_composite
  SELECT a.attnum INTO v_tx_acc_attnum
  FROM pg_catalog.pg_attribute a
  JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'transactions' AND a.attname = 'account_id' AND a.attnum > 0 AND NOT a.attisdropped;

  SELECT a.attnum INTO v_tx_uid_attnum
  FROM pg_catalog.pg_attribute a
  JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'transactions' AND a.attname = 'user_id' AND a.attnum > 0 AND NOT a.attisdropped;

  SELECT a.attnum INTO v_tx_st_attnum
  FROM pg_catalog.pg_attribute a
  JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'transactions' AND a.attname = 'space_type' AND a.attnum > 0 AND NOT a.attisdropped;

  SELECT a.attnum INTO v_tx_scope_attnum
  FROM pg_catalog.pg_attribute a
  JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'transactions' AND a.attname = 'scope_id' AND a.attnum > 0 AND NOT a.attisdropped;

  SELECT a.attnum INTO v_fa_id_attnum
  FROM pg_catalog.pg_attribute a
  JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'financial_accounts' AND a.attname = 'id' AND a.attnum > 0 AND NOT a.attisdropped;

  SELECT a.attnum INTO v_fa_uid_attnum
  FROM pg_catalog.pg_attribute a
  JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'financial_accounts' AND a.attname = 'user_id' AND a.attnum > 0 AND NOT a.attisdropped;

  SELECT a.attnum INTO v_fa_st_attnum
  FROM pg_catalog.pg_attribute a
  JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'financial_accounts' AND a.attname = 'space_type' AND a.attnum > 0 AND NOT a.attisdropped;

  SELECT a.attnum INTO v_fa_scope_attnum
  FROM pg_catalog.pg_attribute a
  JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'financial_accounts' AND a.attname = 'scope_id' AND a.attnum > 0 AND NOT a.attisdropped;

  SELECT COUNT(*)::INTEGER
  INTO v_con_count
  FROM pg_catalog.pg_constraint con
  JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_catalog.pg_class cp ON cp.oid = con.confrelid
  JOIN pg_catalog.pg_namespace np ON np.oid = cp.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname = 'transactions'
    AND np.nspname = 'public'
    AND cp.relname = 'financial_accounts'
    AND con.contype = 'f'
    AND v_tx_acc_attnum = ANY(con.conkey::smallint[]);

  IF v_con_count <> 1 THEN
    RAISE EXCEPTION 'Phase 2 post-contrôle : FK transactions.account_id absente ou ambiguë (count=%)', v_con_count;
  END IF;

  SELECT
    con.conname,
    con.confdeltype,
    con.convalidated,
    (
      SELECT pg_catalog.array_agg(a.attnum ORDER BY k.ord)
      FROM pg_catalog.unnest(con.conkey::smallint[]) WITH ORDINALITY AS k(attnum, ord)
      JOIN pg_catalog.pg_attribute a
        ON a.attrelid = con.conrelid AND a.attnum = k.attnum AND a.attnum > 0 AND NOT a.attisdropped
    ),
    (
      SELECT pg_catalog.array_agg(a.attnum ORDER BY k.ord)
      FROM pg_catalog.unnest(con.confkey::smallint[]) WITH ORDINALITY AS k(attnum, ord)
      JOIN pg_catalog.pg_attribute a
        ON a.attrelid = con.confrelid AND a.attnum = k.attnum AND a.attnum > 0 AND NOT a.attisdropped
    ),
    pg_catalog.cardinality(con.conkey),
    pg_catalog.cardinality(con.confkey)
  INTO v_con_name, v_deltype, v_convalidated, v_conkey, v_confkey, v_conkey_len, v_confkey_len
  FROM pg_catalog.pg_constraint con
  JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_catalog.pg_class cp ON cp.oid = con.confrelid
  JOIN pg_catalog.pg_namespace np ON np.oid = cp.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname = 'transactions'
    AND np.nspname = 'public'
    AND cp.relname = 'financial_accounts'
    AND con.contype = 'f'
    AND v_tx_acc_attnum = ANY(con.conkey::smallint[]);

  IF v_con_name <> 'fk_tx_account_composite'
     OR v_deltype <> 'r'
     OR NOT v_convalidated
     OR pg_catalog.cardinality(v_conkey) IS DISTINCT FROM v_conkey_len
     OR pg_catalog.cardinality(v_confkey) IS DISTINCT FROM v_confkey_len
     OR v_conkey IS DISTINCT FROM ARRAY[v_tx_acc_attnum, v_tx_uid_attnum, v_tx_st_attnum, v_tx_scope_attnum]::SMALLINT[]
     OR v_confkey IS DISTINCT FROM ARRAY[v_fa_id_attnum, v_fa_uid_attnum, v_fa_st_attnum, v_fa_scope_attnum]::SMALLINT[] THEN
    RAISE EXCEPTION 'Phase 2 post-contrôle : fk_tx_account_composite non conforme (name=%, deltype=%, validated=%, conkey=%, confkey=%)',
      v_con_name, v_deltype, v_convalidated, v_conkey, v_confkey;
  END IF;
END $$;

ANALYZE public.personal_spaces, public.business_spaces, public.activities,
        public.financial_accounts, public.document_counters, public.transfers, public.transactions;

COMMIT;
