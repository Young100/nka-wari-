-- =============================================================================
-- NKA WARI — A2.2b-1 / LOT 0
-- FICHIER : src/db/sql/a2_2b_1/000_preflight_readonly.sql
-- OBJET   : Précontrôles exclusivement en LECTURE SEULE (GO / NO-GO)
-- CIBLE   : PostgreSQL 18.7 (compatible base pré-Phase 1 et pré-Phase 2)
-- EXÉCUTION : NON EXÉCUTÉ automatiquement — lecture seule stricte (BEGIN READ ONLY)
-- =============================================================================
-- GARANTIES :
--   1. Aucune modification de schéma (zéro DDL) et aucune écriture de données (zéro DML).
--   2. Transaction explicitement ouverte en READ ONLY et clôturée par ROLLBACK.
--   3. Compatible avec une base pré-Phase 1 où transactions.reference_code, scope_id,
--      personal_space_id, transfer_id, document_counters et transfers n'existent pas encore
--      (détection dynamique via pg_catalog.pg_attribute / pg_catalog.pg_class + EXECUTE).
--   4. Intègre les correctifs PostgreSQL 18.7 validés (campagne initiale, Lot 0.3 et Lot 0.3.1) :
--      - pg_catalog.substring(expr, start, len) (aucun FROM ... FOR) ;
--      - détection dynamique pg_attribute + EXECUTE pour transactions.reference_code ;
--      - expressions CASE protégées contre les conversions 22P02 ;
--      - contrôle structurel SMALLINT[] de public.transactions.account_id -> public.financial_accounts
--        (rejet explicite si absente, ambiguë, non validée, mauvaise cible, colonnes invalides ou ON DELETE <> RESTRICT).
-- =============================================================================

BEGIN READ ONLY;

DO $$
DECLARE
  v_pg_ver_num        INTEGER;
  v_bad               BIGINT;
  v_null_occurred     BIGINT;
  v_invalid_occ_year  BIGINT;
  v_max_seq           BIGINT;
  v_has_ref_col       BOOLEAN;
  v_has_scope_col     BOOLEAN;
  v_has_dc_table      BOOLEAN;
  v_has_trf_table     BOOLEAN;
  v_has_phase2        BOOLEAN;
  v_has_p2_fa_chk     BOOLEAN;
  v_has_p2_ref_chk    BOOLEAN;
  v_migration_state   TEXT;
  v_fk_count          INTEGER;
  v_fk_name           TEXT;
  v_fk_parent_schema  TEXT;
  v_fk_parent_table   TEXT;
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
  v_tbl               TEXT;
  v_col               TEXT;
  v_parent            TEXT;
  v_p2_name           TEXT;
  v_spec              TEXT[];
  v_idx_rec           RECORD;
  v_idx_pred          TEXT;
  v_idx_key1          TEXT;
  v_idx_key2          TEXT;
  v_sql               TEXT;
BEGIN
  -- ---------------------------------------------------------------------------
  -- 0. VERSION POSTGRESQL 18.7+ (BRANCHE 18.x UNIQUEMENT) & RÔLES / PRIVILÈGES
  -- ---------------------------------------------------------------------------
  v_pg_ver_num := pg_catalog.current_setting('server_version_num')::INTEGER;
  IF v_pg_ver_num < 180007 OR v_pg_ver_num >= 190000 THEN
    RAISE EXCEPTION 'Précontrôle 0.1 : PostgreSQL 18.7 minimum requis dans la branche 18.x (server_version_num attendu dans [180007..189999], détecté: %, server_version_num=%)',
      pg_catalog.version(), v_pg_ver_num;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'ai_studio_admin') THEN
    RAISE EXCEPTION 'Précontrôle 0.2 : rôle ai_studio_admin introuvable';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'ai_studio_app_user') THEN
    RAISE EXCEPTION 'Précontrôle 0.2 : rôle ai_studio_app_user introuvable';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles
    WHERE rolname = 'ai_studio_app_user' AND rolsuper
  ) THEN
    RAISE EXCEPTION 'Précontrôle sécurité 0.3 : ai_studio_app_user ne doit pas être SUPERUSER';
  END IF;
  IF pg_catalog.pg_has_role('ai_studio_app_user', 'ai_studio_admin', 'MEMBER') THEN
    RAISE EXCEPTION 'Précontrôle sécurité 0.3 : ai_studio_app_user ne doit pas être membre de ai_studio_admin';
  END IF;
  IF pg_catalog.pg_has_role('ai_studio_app_user', 'pg_write_all_data', 'MEMBER') THEN
    RAISE EXCEPTION 'Précontrôle sécurité 0.3 : ai_studio_app_user ne doit pas détenir pg_write_all_data';
  END IF;

  -- ---------------------------------------------------------------------------
  -- 0.4 VÉRIFICATION DU SCHÉMA EXISTANT & DÉTECTION D'ARTEFACTS HORS PÉRIMÈTRE
  -- ---------------------------------------------------------------------------
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'users' AND c.relkind IN ('r', 'p')
  )
  OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'personal_spaces' AND c.relkind IN ('r', 'p')
  )
  OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'business_spaces' AND c.relkind IN ('r', 'p')
  )
  OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'activities' AND c.relkind IN ('r', 'p')
  )
  OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'financial_accounts' AND c.relkind IN ('r', 'p')
  )
  OR NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'transactions' AND c.relkind IN ('r', 'p')
  ) THEN
    RAISE EXCEPTION 'Précontrôle schéma 0.4 : une ou plusieurs tables socles (public.*) sont absentes';
  END IF;

  -- Rejet explicite du brouillon obsolète 001_financial_constraints_and_rls.sql s'il avait été appliqué
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger t
    JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'transactions'
      AND t.tgname = 'trg_transactions_immutable_update'
      AND NOT t.tgisinternal
  )
  OR EXISTS (
    SELECT 1 FROM pg_catalog.pg_policies p
    WHERE p.schemaname = 'public'
      AND p.qual LIKE '%app.current_user_id%'
  ) THEN
    RAISE EXCEPTION 'Précontrôle schéma 0.4 : artefacts obsolètes de 001_financial_constraints_and_rls.sql détectés';
  END IF;

  -- Détection préalable d'état de migration (PRE_PHASE1 / POST_PHASE1 / POST_PHASE2)
  SELECT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'document_counters'
  ) INTO v_has_dc_table;

  SELECT EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'transfers'
  ) INTO v_has_trf_table;

  SELECT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint con
    JOIN pg_catalog.pg_namespace n ON n.oid = con.connamespace
    WHERE n.nspname = 'public' AND con.conname = 'chk_transactions_space_scope'
  ) INTO v_has_phase2;

  SELECT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint con
    JOIN pg_catalog.pg_namespace n ON n.oid = con.connamespace
    WHERE n.nspname = 'public' AND con.conname = 'chk_financial_accounts_space_scope'
  ) INTO v_has_p2_fa_chk;

  SELECT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint con
    JOIN pg_catalog.pg_namespace n ON n.oid = con.connamespace
    WHERE n.nspname = 'public' AND con.conname = 'chk_transactions_reference_strict'
  ) INTO v_has_p2_ref_chk;

  IF NOT v_has_dc_table AND NOT v_has_trf_table AND NOT v_has_phase2 AND NOT v_has_p2_fa_chk AND NOT v_has_p2_ref_chk THEN
    v_migration_state := 'PRE_PHASE1';
  ELSIF v_has_dc_table AND v_has_trf_table AND NOT v_has_phase2 AND NOT v_has_p2_fa_chk AND NOT v_has_p2_ref_chk THEN
    v_migration_state := 'POST_PHASE1';
  ELSIF v_has_dc_table AND v_has_trf_table AND v_has_phase2 AND v_has_p2_fa_chk AND v_has_p2_ref_chk THEN
    v_migration_state := 'POST_PHASE2';
  ELSE
    RAISE EXCEPTION 'Précontrôle 0.4 : état de migration incohérent ou partiel (dc=%, trf=%, p2_tx=%, p2_fa=%, p2_ref=%)',
      v_has_dc_table, v_has_trf_table, v_has_phase2, v_has_p2_fa_chk, v_has_p2_ref_chk;
  END IF;

  -- Vérification structurelle bloquante de l'index uq_transactions_reversal_of_id (catalogue PG)
  SELECT
    c_idx.oid,
    c_idx.relkind,
    c_tbl.relname AS table_name,
    am.amname AS am_name,
    ix.indisunique,
    ix.indisvalid,
    ix.indisready,
    ix.indnatts,
    ix.indnkeyatts,
    ix.indexprs IS NOT NULL AS has_exprs,
    ix.indpred IS NOT NULL AS has_pred,
    pg_catalog.pg_get_expr(ix.indpred, ix.indrelid) AS raw_pred,
    ARRAY(
      SELECT a.attname::TEXT
      FROM pg_catalog.unnest(ix.indkey::smallint[]) WITH ORDINALITY AS k(attnum, ord)
      LEFT JOIN pg_catalog.pg_attribute a
        ON a.attrelid = ix.indrelid
       AND a.attnum = k.attnum
       AND NOT a.attisdropped
      ORDER BY k.ord
    ) AS col_names,
    pg_catalog.pg_get_indexdef(c_idx.oid) AS index_def
  INTO v_idx_rec
  FROM pg_catalog.pg_class c_idx
  JOIN pg_catalog.pg_namespace n ON n.oid = c_idx.relnamespace
  LEFT JOIN pg_catalog.pg_index ix ON ix.indexrelid = c_idx.oid
  LEFT JOIN pg_catalog.pg_class c_tbl ON c_tbl.oid = ix.indrelid
  LEFT JOIN pg_catalog.pg_am am ON am.oid = c_idx.relam
  WHERE n.nspname = 'public'
    AND c_idx.relname = 'uq_transactions_reversal_of_id';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Précontrôle 0.4 : index requis public.uq_transactions_reversal_of_id absent (appliquer drizzle/0001_uq_transactions_reversal_of_id.sql au préalable)';
  END IF;
  IF v_idx_rec.relkind NOT IN ('i', 'I') THEN
    RAISE EXCEPTION 'Précontrôle 0.4 : public.uq_transactions_reversal_of_id n''est pas un index (relkind=%)', v_idx_rec.relkind;
  END IF;
  v_idx_pred := CASE
    WHEN v_idx_rec.has_pred
    THEN pg_catalog.btrim(pg_catalog.regexp_replace(v_idx_rec.raw_pred, '\s+', ' ', 'g'), '() ')
    ELSE NULL
  END;
  IF v_idx_rec.table_name IS DISTINCT FROM 'transactions'
     OR v_idx_rec.am_name IS DISTINCT FROM 'btree'
     OR v_idx_rec.indisunique IS DISTINCT FROM TRUE
     OR v_idx_rec.indisvalid IS DISTINCT FROM TRUE
     OR v_idx_rec.indisready IS DISTINCT FROM TRUE
     OR v_idx_rec.indnatts IS DISTINCT FROM 1
     OR v_idx_rec.indnkeyatts IS DISTINCT FROM 1
     OR v_idx_rec.has_exprs IS DISTINCT FROM FALSE
     OR v_idx_rec.col_names IS DISTINCT FROM ARRAY['reversal_of_id']::TEXT[]
     OR v_idx_pred IS DISTINCT FROM 'reversal_of_id IS NOT NULL' THEN
    RAISE EXCEPTION 'Précontrôle 0.4 : définition invalide pour public.uq_transactions_reversal_of_id (attendu UNIQUE btree sur public.transactions (reversal_of_id) WHERE reversal_of_id IS NOT NULL ; actuel: %)',
      COALESCE(v_idx_rec.index_def, '<inconnu>');
  END IF;

  SELECT COUNT(*) INTO v_bad FROM (
    SELECT t.reversal_of_id
    FROM public.transactions t
    WHERE t.reversal_of_id IS NOT NULL
    GROUP BY t.reversal_of_id
    HAVING COUNT(*) > 1
  ) dup_rev;
  IF v_bad > 0 THEN
    RAISE EXCEPTION 'Précontrôle 0.4 : % doublon(s) sur transactions.reversal_of_id', v_bad;
  END IF;

  -- Vérification des clés étrangères user_id -> public.users(id) (comparaison smallint[] via attnum)
  SELECT a.attnum INTO v_parent_id_attnum
  FROM pg_catalog.pg_attribute a
  JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'users' AND a.attname = 'id' AND a.attnum > 0 AND NOT a.attisdropped;

  IF v_parent_id_attnum IS NULL THEN
    RAISE EXCEPTION 'Précontrôle FK user_id 0.4 : colonne public.users.id introuvable';
  END IF;

  FOREACH v_tbl IN ARRAY ARRAY['personal_spaces', 'business_spaces', 'financial_accounts', 'transactions'] LOOP
    SELECT a.attnum INTO v_user_attnum
    FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = v_tbl AND a.attname = 'user_id' AND a.attnum > 0 AND NOT a.attisdropped;

    IF v_user_attnum IS NULL THEN
      RAISE EXCEPTION 'Précontrôle FK user_id 0.4 : colonne public.%.user_id introuvable', v_tbl;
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
      RAISE EXCEPTION 'Précontrôle FK user_id 0.4 : %.user_id -> users(id) doit avoir exactement 1 contrainte identifiable (trouvé: %)',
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
      RAISE EXCEPTION 'Précontrôle FK user_id 0.4 : la contrainte % (%.user_id) n''est pas validée', v_fk_name, v_tbl;
    END IF;
    IF pg_catalog.cardinality(v_fk_conkey) IS DISTINCT FROM v_fk_conkey_len
       OR pg_catalog.cardinality(v_fk_confkey) IS DISTINCT FROM v_fk_confkey_len
       OR v_fk_conkey IS DISTINCT FROM ARRAY[v_user_attnum]::SMALLINT[]
       OR v_fk_confkey IS DISTINCT FROM ARRAY[v_parent_id_attnum]::SMALLINT[] THEN
      RAISE EXCEPTION 'Précontrôle FK user_id 0.4 : structure de colonnes invalide sur % (%.user_id -> users(id))',
        v_fk_name, v_tbl;
    END IF;
    IF v_fk_name NOT IN (v_tbl || '_user_id_users_id_fk', v_tbl || '_user_id_fkey') THEN
      RAISE EXCEPTION 'Précontrôle FK user_id 0.4 : nom de contrainte inattendu sur %.user_id (%) — vérification manuelle requise',
        v_tbl, v_fk_name;
    END IF;
    IF v_fk_deltype NOT IN ('c', 'r') THEN
      RAISE EXCEPTION 'Précontrôle FK user_id 0.4 : action ON DELETE inattendue (%) sur contrainte %',
        v_fk_deltype, v_fk_name;
    END IF;
    IF v_migration_state <> 'PRE_PHASE1' AND v_fk_deltype <> 'r' THEN
      RAISE EXCEPTION 'Précontrôle FK user_id 0.4 [%]: la contrainte % (%.user_id) conserve confdeltype=% (ON DELETE RESTRICT requis)',
        v_migration_state, v_fk_name, v_tbl, v_fk_deltype;
    END IF;
    IF v_migration_state = 'PRE_PHASE1' AND v_fk_deltype = 'c' THEN
      RAISE NOTICE 'Information FK user_id 0.4 [pré-Phase 1] : % (%.user_id) est actuellement en ON DELETE CASCADE et sera convertie en ON DELETE RESTRICT en Phase 1.',
        v_fk_name, v_tbl;
    END IF;
  END LOOP;

  -- Vérification des 3 clés étrangères espaces selon l'état (PRE_PHASE1 / POST_PHASE1 / POST_PHASE2)
  -- Ordre topologique canonique enfant -> parent harmonisé avec 001_phase1_foundation.sql
  FOREACH v_spec SLICE 1 IN ARRAY ARRAY[
    ARRAY['transactions', 'business_space_id', 'business_spaces', 'fk_tx_business_restrict'],
    ARRAY['financial_accounts', 'business_space_id', 'business_spaces', 'fk_fa_business_restrict'],
    ARRAY['financial_accounts', 'personal_space_id', 'personal_spaces', 'fk_fa_personal_restrict']
  ] LOOP
    v_tbl     := v_spec[1];
    v_col     := v_spec[2];
    v_parent  := v_spec[3];
    v_p2_name := v_spec[4];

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
      RAISE EXCEPTION 'Précontrôle FK espace 0.4 [%]: colonne attendue introuvable sur %.% ou %',
        v_migration_state, v_tbl, v_col, v_parent;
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
      RAISE EXCEPTION 'Précontrôle FK espace 0.4 [%]: %.% -> % doit avoir exactement 1 contrainte identifiable (trouvé: %)',
        v_migration_state, v_tbl, v_col, v_parent, v_fk_count;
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
      RAISE EXCEPTION 'Précontrôle FK espace 0.4 [%]: la contrainte % (%.%) n''est pas validée (convalidated=false)',
        v_migration_state, v_fk_name, v_tbl, v_col;
    END IF;
    IF pg_catalog.cardinality(v_fk_conkey) IS DISTINCT FROM v_fk_conkey_len
       OR pg_catalog.cardinality(v_fk_confkey) IS DISTINCT FROM v_fk_confkey_len THEN
      RAISE EXCEPTION 'Précontrôle FK espace 0.4 [%]: colonne supprimée ou invalide référencée par % (%.%)',
        v_migration_state, v_fk_name, v_tbl, v_col;
    END IF;

    IF v_migration_state = 'PRE_PHASE1' THEN
      IF v_fk_conkey IS DISTINCT FROM ARRAY[v_col_attnum]::SMALLINT[]
         OR v_fk_confkey IS DISTINCT FROM ARRAY[v_parent_id_attnum]::SMALLINT[] THEN
        RAISE EXCEPTION 'Précontrôle FK espace 0.4 [pré-Phase 1] : structure inattendue sur % (%.% -> % ; conkey=%, confkey=%)',
          v_fk_name, v_tbl, v_col, v_parent, v_fk_conkey, v_fk_confkey;
      END IF;
      IF v_fk_name NOT IN (v_tbl || '_' || v_col || '_' || v_parent || '_id_fk', v_tbl || '_' || v_col || '_fkey') THEN
        RAISE EXCEPTION 'Précontrôle FK espace 0.4 [pré-Phase 1] : nom de contrainte inattendu (%) sur %.%',
          v_fk_name, v_tbl, v_col;
      END IF;
      IF v_fk_deltype NOT IN ('c', 'r') THEN
        RAISE EXCEPTION 'Précontrôle FK espace 0.4 [pré-Phase 1] : action ON DELETE inattendue (%) sur %',
          v_fk_deltype, v_fk_name;
      END IF;
      IF v_fk_deltype = 'c' THEN
        RAISE NOTICE 'Information FK espace 0.4 [pré-Phase 1] : % (%.%) est actuellement en ON DELETE CASCADE et sera convertie en ON DELETE RESTRICT en Phase 1.',
          v_fk_name, v_tbl, v_col;
      END IF;
    ELSIF v_migration_state = 'POST_PHASE1' THEN
      IF v_fk_conkey IS DISTINCT FROM ARRAY[v_col_attnum]::SMALLINT[]
         OR v_fk_confkey IS DISTINCT FROM ARRAY[v_parent_id_attnum]::SMALLINT[] THEN
        RAISE EXCEPTION 'Précontrôle FK espace 0.4 [post-Phase 1] : structure inattendue sur % (%.% -> % ; conkey=%, confkey=%)',
          v_fk_name, v_tbl, v_col, v_parent, v_fk_conkey, v_fk_confkey;
      END IF;
      IF v_fk_name <> (v_tbl || '_' || v_col || '_' || v_parent || '_id_fk') THEN
        RAISE EXCEPTION 'Précontrôle FK espace 0.4 [post-Phase 1] : nom canonique attendu (%) non respecté (actuel: %)',
          v_tbl || '_' || v_col || '_' || v_parent || '_id_fk', v_fk_name;
      END IF;
      IF v_fk_deltype <> 'r' THEN
        RAISE EXCEPTION 'Précontrôle FK espace 0.4 [post-Phase 1] : la contrainte % (%.%) conserve confdeltype=% (ON DELETE RESTRICT requis dès la Phase 1)',
          v_fk_name, v_tbl, v_col, v_fk_deltype;
      END IF;
    ELSE
      -- POST_PHASE2 : structure finale composite (col, user_id) -> (id, user_id) ON DELETE RESTRICT
      IF v_fk_conkey IS DISTINCT FROM ARRAY[v_col_attnum, v_user_attnum]::SMALLINT[]
         OR v_fk_confkey IS DISTINCT FROM ARRAY[v_parent_id_attnum, v_parent_usr_attnum]::SMALLINT[] THEN
        RAISE EXCEPTION 'Précontrôle FK espace 0.4 [post-Phase 2] : structure composite attendue sur % (%.% -> % ; conkey=%, confkey=%)',
          v_fk_name, v_tbl, v_col, v_parent, v_fk_conkey, v_fk_confkey;
      END IF;
      IF v_fk_name <> v_p2_name THEN
        RAISE EXCEPTION 'Précontrôle FK espace 0.4 [post-Phase 2] : nom final attendu (%) non respecté (actuel: %)',
          v_p2_name, v_fk_name;
      END IF;
      IF v_fk_deltype <> 'r' THEN
        RAISE EXCEPTION 'Précontrôle FK espace 0.4 [post-Phase 2] : la contrainte % (%.%) conserve confdeltype=% (ON DELETE RESTRICT requis)',
          v_fk_name, v_tbl, v_col, v_fk_deltype;
      END IF;
    END IF;
  END LOOP;

  -- Vérification structurelle de la clé étrangère public.transactions.account_id -> public.financial_accounts
  -- (indépendante du nom de contrainte, cohérente avec Phase 2 et stricte en ON DELETE RESTRICT dès PRE_PHASE1)
  SELECT a.attnum INTO v_tx_acc_attnum
  FROM pg_catalog.pg_attribute a
  JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'transactions' AND a.attname = 'account_id' AND a.attnum > 0 AND NOT a.attisdropped;

  SELECT a.attnum INTO v_fa_id_attnum
  FROM pg_catalog.pg_attribute a
  JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'financial_accounts' AND a.attname = 'id' AND a.attnum > 0 AND NOT a.attisdropped;

  IF v_tx_acc_attnum IS NULL OR v_fa_id_attnum IS NULL THEN
    RAISE EXCEPTION 'Précontrôle FK account_id 0.4 [%]: colonne attendue introuvable sur public.transactions (account_id) ou public.financial_accounts (id)',
      v_migration_state;
  END IF;

  IF v_migration_state = 'POST_PHASE2' THEN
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

    IF v_tx_uid_attnum IS NULL OR v_tx_st_attnum IS NULL OR v_tx_scope_attnum IS NULL
       OR v_fa_uid_attnum IS NULL OR v_fa_st_attnum IS NULL OR v_fa_scope_attnum IS NULL THEN
      RAISE EXCEPTION 'Précontrôle FK account_id 0.4 [POST_PHASE2]: colonne composite attendue introuvable sur public.transactions ou public.financial_accounts';
    END IF;
  END IF;

  SELECT COUNT(*)::INTEGER
  INTO v_fk_count
  FROM pg_catalog.pg_constraint con
  JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname = 'transactions'
    AND con.contype = 'f'
    AND v_tx_acc_attnum = ANY(con.conkey::smallint[]);

  IF v_fk_count = 0 THEN
    RAISE EXCEPTION 'Précontrôle FK account_id 0.4 [%]: clé étrangère absente sur public.transactions.account_id (référence ON DELETE RESTRICT vers public.financial_accounts requise)',
      v_migration_state;
  ELSIF v_fk_count > 1 THEN
    RAISE EXCEPTION 'Précontrôle FK account_id 0.4 [%]: clé étrangère ambiguë sur public.transactions.account_id (% contraintes détectées au lieu d''une seule)',
      v_migration_state, v_fk_count;
  END IF;

  SELECT
    con.conname,
    np.nspname,
    cp.relname,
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
  INTO v_fk_name, v_fk_parent_schema, v_fk_parent_table, v_fk_deltype, v_fk_validated,
       v_fk_conkey, v_fk_confkey, v_fk_conkey_len, v_fk_confkey_len
  FROM pg_catalog.pg_constraint con
  JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_catalog.pg_class cp ON cp.oid = con.confrelid
  JOIN pg_catalog.pg_namespace np ON np.oid = cp.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname = 'transactions'
    AND con.contype = 'f'
    AND v_tx_acc_attnum = ANY(con.conkey::smallint[]);

  IF v_fk_parent_schema IS DISTINCT FROM 'public'
     OR v_fk_parent_table IS DISTINCT FROM 'financial_accounts' THEN
    RAISE EXCEPTION 'Précontrôle FK account_id 0.4 [%]: contrainte % mal configurée — pointe vers %.% au lieu de public.financial_accounts',
      v_migration_state, v_fk_name, v_fk_parent_schema, v_fk_parent_table;
  END IF;

  IF NOT v_fk_validated THEN
    RAISE EXCEPTION 'Précontrôle FK account_id 0.4 [%]: la contrainte % (public.transactions.account_id) n''est pas validée (convalidated=false)',
      v_migration_state, v_fk_name;
  END IF;

  IF pg_catalog.cardinality(v_fk_conkey) IS DISTINCT FROM v_fk_conkey_len
     OR pg_catalog.cardinality(v_fk_confkey) IS DISTINCT FROM v_fk_confkey_len THEN
    RAISE EXCEPTION 'Précontrôle FK account_id 0.4 [%]: colonne supprimée ou invalide référencée par % (public.transactions.account_id)',
      v_migration_state, v_fk_name;
  END IF;

  IF v_migration_state IN ('PRE_PHASE1', 'POST_PHASE1') THEN
    IF v_fk_conkey IS DISTINCT FROM ARRAY[v_tx_acc_attnum]::SMALLINT[]
       OR v_fk_confkey IS DISTINCT FROM ARRAY[v_fa_id_attnum]::SMALLINT[] THEN
      RAISE EXCEPTION 'Précontrôle FK account_id 0.4 [%]: structure de colonnes mal configurée sur % (attendu: public.transactions(account_id) -> public.financial_accounts(id) ; conkey=%, confkey=%)',
        v_migration_state, v_fk_name, v_fk_conkey, v_fk_confkey;
    END IF;
  ELSE
    -- POST_PHASE2 : structure finale composite (account_id, user_id, space_type, scope_id) -> (id, user_id, space_type, scope_id)
    IF v_fk_conkey IS DISTINCT FROM ARRAY[v_tx_acc_attnum, v_tx_uid_attnum, v_tx_st_attnum, v_tx_scope_attnum]::SMALLINT[]
       OR v_fk_confkey IS DISTINCT FROM ARRAY[v_fa_id_attnum, v_fa_uid_attnum, v_fa_st_attnum, v_fa_scope_attnum]::SMALLINT[] THEN
      RAISE EXCEPTION 'Précontrôle FK account_id 0.4 [POST_PHASE2]: structure composite attendue sur % (public.transactions(account_id, user_id, space_type, scope_id) -> public.financial_accounts(id, user_id, space_type, scope_id) ; conkey=%, confkey=%)',
        v_fk_name, v_fk_conkey, v_fk_confkey;
    END IF;
  END IF;

  IF v_fk_deltype = 'c' THEN
    RAISE EXCEPTION 'Précontrôle FK account_id 0.4 [%]: contrainte % (public.transactions.account_id) mal configurée avec ON DELETE CASCADE (confdeltype=c) — ON DELETE RESTRICT (r) requis',
      v_migration_state, v_fk_name;
  ELSIF v_fk_deltype <> 'r' THEN
    RAISE EXCEPTION 'Précontrôle FK account_id 0.4 [%]: action ON DELETE non autorisée (confdeltype=%) sur la contrainte % (public.transactions.account_id) — ON DELETE RESTRICT (r) requis',
      v_migration_state, v_fk_deltype, v_fk_name;
  END IF;

  -- Vérification structurelle des index cibles s'ils existent déjà dans public
  SELECT
    c_idx.oid, c_idx.relkind, c_tbl.relname AS table_name, am.amname AS am_name,
    ix.indisunique, ix.indisvalid, ix.indisready, ix.indnatts, ix.indnkeyatts,
    ix.indpred IS NOT NULL AS has_pred,
    pg_catalog.pg_get_indexdef(c_idx.oid) AS index_def
  INTO v_idx_rec
  FROM pg_catalog.pg_class c_idx
  JOIN pg_catalog.pg_namespace n ON n.oid = c_idx.relnamespace
  LEFT JOIN pg_catalog.pg_index ix ON ix.indexrelid = c_idx.oid
  LEFT JOIN pg_catalog.pg_class c_tbl ON c_tbl.oid = ix.indrelid
  LEFT JOIN pg_catalog.pg_am am ON am.oid = c_idx.relam
  WHERE n.nspname = 'public' AND c_idx.relname = 'uq_activities_business_space_code_norm';

  IF FOUND THEN
    IF v_idx_rec.relkind NOT IN ('i', 'I') THEN
      RAISE EXCEPTION 'Précontrôle index 0.4 : public.uq_activities_business_space_code_norm existe mais n''est pas un index';
    END IF;
    v_idx_key1 := pg_catalog.regexp_replace(pg_catalog.pg_get_indexdef(v_idx_rec.oid, 1, true), '\s+', '', 'g');
    v_idx_key2 := pg_catalog.regexp_replace(pg_catalog.pg_get_indexdef(v_idx_rec.oid, 2, true), '\s+', '', 'g');
    IF v_idx_rec.table_name IS DISTINCT FROM 'activities'
       OR v_idx_rec.am_name IS DISTINCT FROM 'btree'
       OR v_idx_rec.indisunique IS DISTINCT FROM TRUE
       OR v_idx_rec.indisvalid IS DISTINCT FROM TRUE
       OR v_idx_rec.indisready IS DISTINCT FROM TRUE
       OR v_idx_rec.indnatts IS DISTINCT FROM 2
       OR v_idx_rec.indnkeyatts IS DISTINCT FROM 2
       OR v_idx_rec.has_pred IS DISTINCT FROM FALSE
       OR v_idx_key1 IS DISTINCT FROM 'business_space_id'
       OR v_idx_key2 NOT IN ('upper(btrim(code))', '(upper(btrim(code)))', 'pg_catalog.upper(pg_catalog.btrim(code))', '(pg_catalog.upper(pg_catalog.btrim(code)))') THEN
      RAISE EXCEPTION 'Précontrôle index 0.4 : divergence sur public.uq_activities_business_space_code_norm (actuel: %)',
        COALESCE(v_idx_rec.index_def, '<inconnu>');
    END IF;
  END IF;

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

  IF FOUND THEN
    IF v_idx_rec.relkind NOT IN ('i', 'I') THEN
      RAISE EXCEPTION 'Précontrôle index 0.4 : public.uq_transactions_scope_reference_code existe mais n''est pas un index';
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
      RAISE EXCEPTION 'Précontrôle index 0.4 : divergence sur public.uq_transactions_scope_reference_code (attendu UNIQUE partiel WHERE reference_code IS NOT NULL ; actuel: %)',
        COALESCE(v_idx_rec.index_def, '<inconnu>');
    END IF;
  END IF;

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

  IF FOUND THEN
    IF v_idx_rec.relkind NOT IN ('i', 'I') THEN
      RAISE EXCEPTION 'Précontrôle index 0.4 : public.uq_transactions_transfer_group_direction existe mais n''est pas un index';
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
      RAISE EXCEPTION 'Précontrôle index 0.4 : divergence sur public.uq_transactions_transfer_group_direction (actuel: %)',
        COALESCE(v_idx_rec.index_def, '<inconnu>');
    END IF;
  END IF;

  -- Détection dynamique des colonnes A2.2b-1 sur base pré-Phase 1 vs post-Phase 1
  SELECT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'transactions'
      AND a.attname = 'reference_code'
      AND a.attnum > 0
      AND NOT a.attisdropped
  ) INTO v_has_ref_col;

  SELECT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'transactions'
      AND a.attname = 'scope_id'
      AND a.attnum > 0
      AND NOT a.attisdropped
  ) INTO v_has_scope_col;

  -- ---------------------------------------------------------------------------
  -- 1.1 NULL STRUCTURELS SUR TRANSACTIONS & FINANCIAL_ACCOUNTS
  -- ---------------------------------------------------------------------------
  SELECT
    COUNT(*),
    COUNT(*) FILTER (WHERE t.occurred_at IS NULL),
    COUNT(*) FILTER (WHERE
      t.occurred_at IS NOT NULL AND (
        CASE
          WHEN NOT pg_catalog.isfinite(t.occurred_at) THEN TRUE
          WHEN EXTRACT(YEAR FROM (t.occurred_at AT TIME ZONE 'UTC'))::INTEGER NOT BETWEEN 2000 AND 9999 THEN TRUE
          ELSE FALSE
        END
      )
    )
  INTO v_bad, v_null_occurred, v_invalid_occ_year
  FROM public.transactions t
  WHERE t.user_id IS NULL
     OR t.account_id IS NULL
     OR t.space_type IS NULL
     OR t.space_type NOT IN ('PERSONAL', 'BUSINESS')
     OR t.occurred_at IS NULL
     OR (CASE
           WHEN t.occurred_at IS NULL THEN FALSE
           WHEN NOT pg_catalog.isfinite(t.occurred_at) THEN TRUE
           WHEN EXTRACT(YEAR FROM (t.occurred_at AT TIME ZONE 'UTC'))::INTEGER NOT BETWEEN 2000 AND 9999 THEN TRUE
           ELSE FALSE
         END)
     OR t.direction IS NULL OR t.direction NOT IN ('DEBIT', 'CREDIT')
     OR t.entry_kind IS NULL
     OR t.status IS NULL OR t.status NOT IN ('DRAFT', 'VALIDATED')
     OR t.amount IS NULL OR t.amount <= 0
     OR t.currency IS NULL OR pg_catalog.btrim(t.currency) = ''
     OR t.label IS NULL OR pg_catalog.btrim(t.label) = '';

  IF v_null_occurred > 0 THEN
    RAISE EXCEPTION 'Précontrôle 1.1 : % transaction(s) avec occurred_at IS NULL (aucune reconstruction automatique)',
      v_null_occurred;
  END IF;
  IF v_invalid_occ_year > 0 THEN
    RAISE EXCEPTION 'Précontrôle 1.1 : % transaction(s) avec occurred_at non fini ou année UTC hors [2000..9999]',
      v_invalid_occ_year;
  END IF;
  IF v_bad > 0 THEN
    RAISE EXCEPTION 'Précontrôle 1.1 : % transaction(s) avec colonne obligatoire NULL ou domaine invalide', v_bad;
  END IF;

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
    RAISE EXCEPTION 'Précontrôle 1.1 comptes : % compte(s) financier(s) incohérent(s)', v_bad;
  END IF;

  -- ---------------------------------------------------------------------------
  -- 1.2 CODES ACT : PRÉSERVATION ACT-IMP, VALIDITÉ NORMALISÉE ET ABSENCE DE COLLISION
  -- ---------------------------------------------------------------------------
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
    RAISE EXCEPTION 'Précontrôle ACT 1.2a : % code(s) invalide(s), vide(s) ou numérique(s) > 6 chiffres', v_bad;
  END IF;

  SELECT COUNT(*) INTO v_bad FROM (
    SELECT a.business_space_id, pg_catalog.upper(pg_catalog.btrim(a.code)) AS norm_code
    FROM public.activities a
    GROUP BY a.business_space_id, pg_catalog.upper(pg_catalog.btrim(a.code))
    HAVING COUNT(*) > 1
  ) act_dup;
  IF v_bad > 0 THEN
    RAISE EXCEPTION 'Précontrôle ACT 1.2b : % doublon(s) détecté(s) après normalisation UPPER(BTRIM)', v_bad;
  END IF;

  SELECT COUNT(*) INTO v_bad
  FROM public.activities a
  WHERE pg_catalog.upper(pg_catalog.btrim(a.code)) = 'ACT-IMP'
    AND a.code <> 'ACT-IMP';
  IF v_bad > 0 THEN
    RAISE EXCEPTION 'Précontrôle ACT 1.2c : % variante(s) non canonique(s) de ACT-IMP détectée(s)', v_bad;
  END IF;

  -- ---------------------------------------------------------------------------
  -- 1.3a COHÉRENCE TRANSACTIONS <-> COMPTES <-> ESPACES <-> ACTIVITÉS & TEMPS UTC
  -- ---------------------------------------------------------------------------
  SELECT COUNT(*) INTO v_bad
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
  IF v_bad > 0 THEN
    RAISE EXCEPTION 'Précontrôle 1.3a : % transaction(s) avec NULL interdit, année UTC invalide ou incohérence compte/espace/activité', v_bad;
  END IF;

  -- Si scope_id est déjà présent sur transactions, vérifier dès le précontrôle sa cohérence stricte
  IF v_has_scope_col THEN
    EXECUTE $sql$
      SELECT COUNT(*)
      FROM public.transactions t
      JOIN public.financial_accounts fa ON fa.id = t.account_id
      WHERE t.scope_id IS NOT NULL
        AND t.scope_id IS DISTINCT FROM COALESCE(fa.personal_space_id, fa.business_space_id)
    $sql$ INTO v_bad;
    IF v_bad > 0 THEN
      RAISE EXCEPTION 'Précontrôle 1.3a-scope : % transaction(s) avec scope_id divergent du compte', v_bad;
    END IF;
  END IF;

  -- ---------------------------------------------------------------------------
  -- 1.3b RÉFÉRENCES NW EXISTANTES (DYNAMIQUE VIA pg_attribute + EXECUTE)
  -- ---------------------------------------------------------------------------
  IF v_has_ref_col THEN
    EXECUTE $sql$
      SELECT COUNT(*)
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
        END
    $sql$ INTO v_bad;
    IF v_bad > 0 THEN
      RAISE EXCEPTION 'Précontrôle 1.3b : % référence(s) NW existante(s) malformée(s) ou désynchronisée(s)', v_bad;
    END IF;

    EXECUTE $sql$
      SELECT COUNT(*) FROM (
        SELECT t.user_id,
               t.space_type,
               COALESCE(fa.personal_space_id, fa.business_space_id) AS scope_id,
               EXTRACT(YEAR FROM (t.occurred_at AT TIME ZONE 'UTC'))::INTEGER AS year_utc,
               t.reference_code
        FROM public.transactions t
        JOIN public.financial_accounts fa ON fa.id = t.account_id
        WHERE t.reference_code IS NOT NULL
        GROUP BY t.user_id,
                 t.space_type,
                 COALESCE(fa.personal_space_id, fa.business_space_id),
                 EXTRACT(YEAR FROM (t.occurred_at AT TIME ZONE 'UTC'))::INTEGER,
                 t.reference_code
        HAVING COUNT(*) > 1
      ) dup_nw
    $sql$ INTO v_bad;
    IF v_bad > 0 THEN
      RAISE EXCEPTION 'Précontrôle 1.3b : % doublon(s) NW dans (user_id, space_type, scope_id, year)', v_bad;
    END IF;
  END IF;

  -- ---------------------------------------------------------------------------
  -- 1.3c VALIDATION BILATÉRALE DES TRANSFERTS HISTORIQUES (DYNAMIQUE SI reference_code PRÉSENT)
  -- ---------------------------------------------------------------------------
  v_sql := $sql$
    SELECT COUNT(*) FROM (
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
  $sql$;

  IF v_has_ref_col THEN
    v_sql := v_sql || $sql$
          OR (
            COUNT(*) FILTER (WHERE t.reference_code IS NOT NULL) = 2
            AND MIN(t.space_type) IS NOT DISTINCT FROM MAX(t.space_type)
            AND MIN(COALESCE(fa.personal_space_id, fa.business_space_id))
                IS NOT DISTINCT FROM MAX(COALESCE(fa.personal_space_id, fa.business_space_id))
            AND MIN(t.reference_code) IS NOT DISTINCT FROM MAX(t.reference_code)
          )
    $sql$;
  END IF;

  v_sql := v_sql || ') bad_trf';
  EXECUTE v_sql INTO v_bad;
  IF v_bad > 0 THEN
    RAISE EXCEPTION 'Précontrôle 1.3c : % groupe(s) de transfert historique(s) invalide(s)', v_bad;
  END IF;

  -- ---------------------------------------------------------------------------
  -- 1.4 CONTRÔLE DES CAPACITÉS <= 999999 (NW, TRF, ACT)
  -- ---------------------------------------------------------------------------
  -- 1.4a Capacité NW compartimentée par (user_id, space_type, scope_id, year_utc)
  IF v_has_ref_col THEN
    EXECUTE $sql$
      WITH nw_compartments AS (
        SELECT
          t.user_id,
          t.space_type,
          COALESCE(fa.personal_space_id, fa.business_space_id) AS scope_id,
          EXTRACT(YEAR FROM (t.occurred_at AT TIME ZONE 'UTC'))::INTEGER AS year_utc,
          COALESCE(MAX(
            CASE
              WHEN t.reference_code ~ '^NW-[0-9]{4}-[0-9]{6}$'
              THEN pg_catalog.substring(t.reference_code, 9, 6)::INTEGER
              ELSE 0
            END
          ), 0) AS max_existing_seq,
          COUNT(*) FILTER (WHERE t.reference_code IS NULL) AS missing_count
        FROM public.transactions t
        JOIN public.financial_accounts fa ON fa.id = t.account_id
        GROUP BY
          t.user_id,
          t.space_type,
          COALESCE(fa.personal_space_id, fa.business_space_id),
          EXTRACT(YEAR FROM (t.occurred_at AT TIME ZONE 'UTC'))::INTEGER
      ),
      nw_capacity AS (
        SELECT (max_existing_seq + missing_count) AS final_required_seq
        FROM nw_compartments
      )
      SELECT
        COUNT(*) FILTER (WHERE final_required_seq > 999999),
        COALESCE(MAX(final_required_seq), 0)
      FROM nw_capacity
    $sql$ INTO v_bad, v_max_seq;
  ELSE
    EXECUTE $sql$
      WITH nw_capacity AS (
        SELECT COUNT(*) AS final_required_seq
        FROM public.transactions t
        JOIN public.financial_accounts fa ON fa.id = t.account_id
        GROUP BY
          t.user_id,
          t.space_type,
          COALESCE(fa.personal_space_id, fa.business_space_id),
          EXTRACT(YEAR FROM (t.occurred_at AT TIME ZONE 'UTC'))::INTEGER
      )
      SELECT
        COUNT(*) FILTER (WHERE final_required_seq > 999999),
        COALESCE(MAX(final_required_seq), 0)
      FROM nw_capacity
    $sql$ INTO v_bad, v_max_seq;
  END IF;

  IF v_bad > 0 OR v_max_seq > 999999 THEN
    RAISE EXCEPTION 'Précontrôle capacité 1.4a (NW) : % compartiment(s) dépassent 999999 (max=%)',
      v_bad, v_max_seq;
  END IF;

  -- 1.4b Capacité TRF dans l'espace du compte source
  IF v_has_trf_table THEN
    EXECUTE $sql$
      SELECT COALESCE(MAX(final_val), 0) FROM (
        SELECT
          COALESCE(MAX(
            CASE
              WHEN tr.reference_code ~ '^TRF-[0-9]{4}-[0-9]{6}$'
              THEN pg_catalog.substring(tr.reference_code, 10, 6)::INTEGER
              ELSE 0
            END
          ), 0) + COUNT(*) FILTER (WHERE tr.id IS NULL) AS final_val
        FROM public.transactions deb
        JOIN public.financial_accounts fa_src ON fa_src.id = deb.account_id
        LEFT JOIN public.transfers tr ON tr.transfer_group_id = deb.transfer_group_id
        WHERE deb.transfer_group_id IS NOT NULL
          AND deb.direction = 'DEBIT'
        GROUP BY
          deb.user_id,
          deb.space_type,
          COALESCE(fa_src.personal_space_id, fa_src.business_space_id),
          EXTRACT(YEAR FROM (deb.occurred_at AT TIME ZONE 'UTC'))::INTEGER
      ) trf_cap
    $sql$ INTO v_max_seq;
  ELSE
    SELECT COALESCE(MAX(final_last_value), 0) INTO v_max_seq FROM (
      SELECT COUNT(*) AS final_last_value
      FROM public.transactions deb
      JOIN public.financial_accounts fa_src ON fa_src.id = deb.account_id
      WHERE deb.transfer_group_id IS NOT NULL
        AND deb.direction = 'DEBIT'
      GROUP BY
        deb.user_id,
        deb.space_type,
        COALESCE(fa_src.personal_space_id, fa_src.business_space_id),
        EXTRACT(YEAR FROM (deb.occurred_at AT TIME ZONE 'UTC'))::INTEGER
    ) trf_cap;
  END IF;

  IF v_max_seq > 999999 THEN
    RAISE EXCEPTION 'Précontrôle capacité 1.4b (TRF) : plafond 999999 dépassé (max=%)', v_max_seq;
  END IF;

  -- 1.4c Capacité ACT par espace professionnel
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
    RAISE EXCEPTION 'Précontrôle capacité 1.4c (ACT) : plafond 999999 dépassé (max=%)', v_max_seq;
  END IF;

  RAISE NOTICE 'PREFLIGHT READONLY OK : state=%, version_num=%, ref_col=%, scope_col=%, dc_table=%, trf_table=%',
    v_migration_state, v_pg_ver_num, v_has_ref_col, v_has_scope_col, v_has_dc_table, v_has_trf_table;
END $$;

ROLLBACK;
