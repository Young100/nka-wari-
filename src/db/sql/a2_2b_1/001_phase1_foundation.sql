-- =============================================================================
-- NKA WARI — A2.2b-1 / LOT 0
-- FICHIER : src/db/sql/a2_2b_1/001_phase1_foundation.sql
-- OBJET   : Phase 1 — Précontrôles, sécurisation des schémas, tables de transition,
--           backfills NW/TRF/ACT, allocateur atomique et RPC de transfert atomique
-- CIBLE   : PostgreSQL 18.7 (sous rôle ai_studio_admin)
-- STATUT  : CONSOLIDÉ OFFICIEL — NON EXÉCUTÉ (NE PAS EXÉCUTER SANS VALIDATION)
-- =============================================================================
-- CONDITION PRÉALABLE CRITIQUE (POINT ACT / spaces.router.ts) :
--   La contrainte chk_activities_code_normalized_format (Étape 7) rejette les
--   codes ACT-0, ACT-1 et ACT-0000. Tant que A2.2b-2.3 n'est pas déployé,
--   spaces.router.ts (l. 184-193 & 262-265) peut encore générer ces valeurs sur
--   des saisies extrêmes ou via Date.now().slice(-4).
--   En conséquence, en environnement de production, l'application de Phase 1 doit
--   être accompagnée du déploiement immédiat de A2.2b-2.3 dans la même fenêtre de
--   maintenance avant réouverture du trafic sur /api/spaces/*.
-- =============================================================================

BEGIN;

-- =============================================================================
-- 1. PRÉCONTRÔLES BLOQUANTS (GO / NO-GO) & SÉCURITÉ PRÉ-PHASE 1
-- =============================================================================
DO $$
DECLARE
  v_pg_ver_num       INTEGER;
  v_bad              BIGINT;
  v_null_occurred    BIGINT;
  v_invalid_occ_year BIGINT;
  v_max_seq          BIGINT;
  v_has_ref_col      BOOLEAN;
  v_fk_count         INTEGER;
  v_fk_name          TEXT;
  v_fk_deltype       "char";
  v_fk_validated     BOOLEAN;
  v_fk_conkey        SMALLINT[];
  v_fk_confkey       SMALLINT[];
  v_fk_conkey_len    INTEGER;
  v_fk_confkey_len   INTEGER;
  v_col_attnum       SMALLINT;
  v_user_attnum      SMALLINT;
  v_parent_id_attnum SMALLINT;
  v_tbl              TEXT;
  v_col              TEXT;
  v_parent           TEXT;
  v_spec             TEXT[];
  v_idx_rec          RECORD;
  v_idx_pred         TEXT;
  v_sql              TEXT;
BEGIN
  -- 1.0 Version PostgreSQL 18.7+ (branche 18.x uniquement), rôle exécuteur, sécurité et état initial propre
  v_pg_ver_num := pg_catalog.current_setting('server_version_num')::INTEGER;
  IF v_pg_ver_num < 180007 OR v_pg_ver_num >= 190000 THEN
    RAISE EXCEPTION 'Précontrôle 1.0 : PostgreSQL 18.7 minimum requis dans la branche 18.x (server_version_num attendu dans [180007..189999], détecté: %, server_version_num=%)',
      pg_catalog.version(), v_pg_ver_num;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'ai_studio_admin') THEN
    RAISE EXCEPTION 'Précontrôle 1.0 : rôle ai_studio_admin introuvable';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'ai_studio_app_user') THEN
    RAISE EXCEPTION 'Précontrôle 1.0 : rôle ai_studio_app_user introuvable';
  END IF;
  IF CURRENT_USER <> 'ai_studio_admin' THEN
    RAISE EXCEPTION 'Précontrôle 1.0 : la migration doit être exécutée sous ai_studio_admin (actuel: %)',
      CURRENT_USER;
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles
    WHERE rolname = 'ai_studio_app_user' AND rolsuper
  ) THEN
    RAISE EXCEPTION 'Précontrôle sécurité 1.0 : ai_studio_app_user ne doit pas être SUPERUSER';
  END IF;
  IF pg_catalog.pg_has_role('ai_studio_app_user', 'ai_studio_admin', 'MEMBER') THEN
    RAISE EXCEPTION 'Précontrôle sécurité 1.0 : ai_studio_app_user ne doit pas pouvoir exécuter SET ROLE ai_studio_admin';
  END IF;
  IF pg_catalog.pg_has_role('ai_studio_app_user', 'pg_write_all_data', 'MEMBER') THEN
    RAISE EXCEPTION 'Précontrôle sécurité 1.0 : ai_studio_app_user ne doit pas détenir pg_write_all_data';
  END IF;

  -- Refus de masquage par IF NOT EXISTS sur tables/contraintes structurantes déjà existantes
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname IN ('document_counters', 'transfers')
  ) THEN
    RAISE EXCEPTION 'Précontrôle 1.0 : document_counters ou transfers existe déjà (Phase 1 déjà appliquée ou base sale)';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'nkawari_internal' AND c.relname = 'activities_code_archive'
  ) THEN
    RAISE EXCEPTION 'Précontrôle 1.0 : nkawari_internal.activities_code_archive existe déjà';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint con
    JOIN pg_catalog.pg_namespace n ON n.oid = con.connamespace
    WHERE n.nspname = 'public'
      AND con.conname IN (
        'uq_personal_spaces_id_user',
        'uq_business_spaces_id_user',
        'uq_activities_id_business_space',
        'uq_financial_accounts_id_user',
        'uq_financial_accounts_id_user_space_scope',
        'uq_transactions_id_user',
        'chk_activities_code_normalized_format',
        'chk_transactions_reference_format_nullable'
      )
  ) THEN
    RAISE EXCEPTION 'Précontrôle 1.0 : des contraintes Phase 1 existent déjà dans public';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger t
    JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'transactions'
      AND t.tgname = 'trg_transactions_immutable_update'
      AND NOT t.tgisinternal
  ) THEN
    RAISE EXCEPTION 'Précontrôle 1.0 : trigger obsolète trg_transactions_immutable_update détecté (001_financial_constraints_and_rls.sql)';
  END IF;

  -- Vérification de cohérence si des colonnes de transition existent déjà
  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_catalog.pg_type ty ON ty.oid = a.atttypid
    WHERE n.nspname = 'public'
      AND (
        (c.relname = 'financial_accounts' AND a.attname = 'scope_id' AND ty.typname <> 'int4')
        OR (c.relname = 'transactions' AND a.attname IN ('scope_id', 'personal_space_id', 'transfer_id') AND ty.typname <> 'int4')
        OR (c.relname = 'transactions' AND a.attname = 'reference_code' AND ty.typname <> 'text')
      )
      AND a.attnum > 0
      AND NOT a.attisdropped
  ) THEN
    RAISE EXCEPTION 'Précontrôle 1.0 : type de colonne de transition incompatible détecté';
  END IF;

  -- Vérification structurelle bloquante de l'index uq_transactions_reversal_of_id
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
  WHERE n.nspname = 'public' AND c_idx.relname = 'uq_transactions_reversal_of_id';

  IF NOT FOUND OR v_idx_rec.relkind NOT IN ('i', 'I') THEN
    RAISE EXCEPTION 'Précontrôle 1.0 : index requis public.uq_transactions_reversal_of_id absent ou invalide';
  END IF;
  v_idx_pred := CASE WHEN v_idx_rec.has_pred THEN pg_catalog.btrim(pg_catalog.regexp_replace(v_idx_rec.raw_pred, '\s+', ' ', 'g'), '() ') ELSE NULL END;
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
    RAISE EXCEPTION 'Précontrôle 1.0 : structure invalide pour public.uq_transactions_reversal_of_id (actuel: %)',
      COALESCE(v_idx_rec.index_def, '<inconnu>');
  END IF;

  -- Pré-vérification d'identité certaine des 4 clés étrangères user_id -> public.users(id)
  SELECT a.attnum INTO v_parent_id_attnum
  FROM pg_catalog.pg_attribute a
  JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'users' AND a.attname = 'id' AND a.attnum > 0 AND NOT a.attisdropped;

  IF v_parent_id_attnum IS NULL THEN
    RAISE EXCEPTION 'Précontrôle FK user_id 1.0 : colonne public.users.id introuvable';
  END IF;

  FOREACH v_tbl IN ARRAY ARRAY['personal_spaces', 'business_spaces', 'financial_accounts', 'transactions'] LOOP
    SELECT a.attnum INTO v_user_attnum
    FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = v_tbl AND a.attname = 'user_id' AND a.attnum > 0 AND NOT a.attisdropped;

    IF v_user_attnum IS NULL THEN
      RAISE EXCEPTION 'Précontrôle FK user_id 1.0 : colonne public.%.user_id introuvable', v_tbl;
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
      RAISE EXCEPTION 'Précontrôle FK user_id 1.0 : %.user_id -> users(id) doit avoir exactement 1 contrainte identifiable (trouvé: %)',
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
      RAISE EXCEPTION 'Précontrôle FK user_id 1.0 : contrainte % sur %.user_id non validée', v_fk_name, v_tbl;
    END IF;
    IF pg_catalog.cardinality(v_fk_conkey) IS DISTINCT FROM v_fk_conkey_len
       OR pg_catalog.cardinality(v_fk_confkey) IS DISTINCT FROM v_fk_confkey_len
       OR v_fk_conkey IS DISTINCT FROM ARRAY[v_user_attnum]::SMALLINT[]
       OR v_fk_confkey IS DISTINCT FROM ARRAY[v_parent_id_attnum]::SMALLINT[] THEN
      RAISE EXCEPTION 'Précontrôle FK user_id 1.0 : structure de colonnes invalide sur % (%.user_id -> users(id))',
        v_fk_name, v_tbl;
    END IF;
    IF v_fk_name NOT IN (v_tbl || '_user_id_users_id_fk', v_tbl || '_user_id_fkey') THEN
      RAISE EXCEPTION 'Précontrôle FK user_id 1.0 : contrainte non reconnue sur %.user_id (%) — blocage de sécurité',
        v_tbl, v_fk_name;
    END IF;
    IF v_fk_deltype NOT IN ('c', 'r') THEN
      RAISE EXCEPTION 'Précontrôle FK user_id 1.0 : confdeltype inattendu (%) sur %',
        v_fk_deltype, v_fk_name;
    END IF;
  END LOOP;

  -- Pré-vérification d'identité certaine des 3 clés étrangères espaces (ordre topologique enfant -> parent)
  FOREACH v_spec SLICE 1 IN ARRAY ARRAY[
    ARRAY['transactions', 'business_space_id', 'business_spaces'],
    ARRAY['financial_accounts', 'business_space_id', 'business_spaces'],
    ARRAY['financial_accounts', 'personal_space_id', 'personal_spaces']
  ] LOOP
    v_tbl    := v_spec[1];
    v_col    := v_spec[2];
    v_parent := v_spec[3];

    SELECT a.attnum INTO v_col_attnum
    FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = v_tbl AND a.attname = v_col AND a.attnum > 0 AND NOT a.attisdropped;

    SELECT a.attnum INTO v_parent_id_attnum
    FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = v_parent AND a.attname = 'id' AND a.attnum > 0 AND NOT a.attisdropped;

    IF v_col_attnum IS NULL OR v_parent_id_attnum IS NULL THEN
      RAISE EXCEPTION 'Précontrôle FK espace 1.0 : colonne attendue introuvable sur %.% ou %(id)',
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
      RAISE EXCEPTION 'Précontrôle FK espace 1.0 : %.% -> %(id) doit avoir exactement 1 contrainte identifiable (trouvé: %)',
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
      RAISE EXCEPTION 'Précontrôle FK espace 1.0 : la contrainte % (%.%) n''est pas validée',
        v_fk_name, v_tbl, v_col;
    END IF;
    IF pg_catalog.cardinality(v_fk_conkey) IS DISTINCT FROM v_fk_conkey_len
       OR pg_catalog.cardinality(v_fk_confkey) IS DISTINCT FROM v_fk_confkey_len
       OR v_fk_conkey IS DISTINCT FROM ARRAY[v_col_attnum]::SMALLINT[]
       OR v_fk_confkey IS DISTINCT FROM ARRAY[v_parent_id_attnum]::SMALLINT[] THEN
      RAISE EXCEPTION 'Précontrôle FK espace 1.0 : colonnes inattendues sur % (%.% -> % ; conkey=%, confkey=%)',
        v_fk_name, v_tbl, v_col, v_parent, v_fk_conkey, v_fk_confkey;
    END IF;
    IF v_fk_name NOT IN (v_tbl || '_' || v_col || '_' || v_parent || '_id_fk', v_tbl || '_' || v_col || '_fkey') THEN
      RAISE EXCEPTION 'Précontrôle FK espace 1.0 : contrainte non reconnue sur %.% (%) — blocage de sécurité',
        v_tbl, v_col, v_fk_name;
    END IF;
    IF v_fk_deltype NOT IN ('c', 'r') THEN
      RAISE EXCEPTION 'Précontrôle FK espace 1.0 : confdeltype inattendu (%) sur %',
        v_fk_deltype, v_fk_name;
    END IF;
  END LOOP;

  -- Détection dynamique de transactions.reference_code (Correctif PG 18.7 #2)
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

  -- 1.1 NULL structurels sur transactions & financial_accounts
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
    RAISE EXCEPTION 'Précontrôle 1.1 : % transaction(s) avec occurred_at IS NULL', v_null_occurred;
  END IF;
  IF v_invalid_occ_year > 0 THEN
    RAISE EXCEPTION 'Précontrôle 1.1 : % transaction(s) avec occurred_at non fini ou année UTC hors [2000..9999]', v_invalid_occ_year;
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
    RAISE EXCEPTION 'Précontrôle comptes 1.1 : % compte(s) incohérent(s)', v_bad;
  END IF;

  -- 1.2 Codes ACT : préservation ACT-IMP, validité normalisée et absence de collision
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
    RAISE EXCEPTION 'Précontrôle ACT 1.2c : % variante(s) non canonique(s) de ACT-IMP détectée(s) avant normalisation', v_bad;
  END IF;

  -- 1.3a Précontrôle NULL explicite, année UTC et cohérence comptes/espaces/activités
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

  -- 1.3b Précontrôle format, année UTC et unicité NW existantes (dynamique via EXECUTE)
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

  -- 1.3c Validation bilatérale des transferts historiques (Modèle A mono-devise, inter-espaces autorisé)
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

  -- 1.4 Capacités <= 999999 compartimentées (NW, TRF, ACT)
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
  IF v_max_seq > 999999 THEN
    RAISE EXCEPTION 'Précontrôle capacité 1.4b (TRF) : valeur finale post-backfill (%) > 999999', v_max_seq;
  END IF;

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
END $$;

-- =============================================================================
-- 2. SÉCURISATION DES SCHÉMAS (public + schéma privé nkawari_internal)
-- =============================================================================
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM ai_studio_app_user;
GRANT USAGE ON SCHEMA public TO ai_studio_app_user;

CREATE SCHEMA IF NOT EXISTS nkawari_internal AUTHORIZATION ai_studio_admin;
ALTER SCHEMA nkawari_internal OWNER TO ai_studio_admin;
REVOKE ALL ON SCHEMA nkawari_internal FROM PUBLIC;
REVOKE ALL ON SCHEMA nkawari_internal FROM ai_studio_app_user;

DO $$
BEGIN
  IF (
    SELECT pg_catalog.pg_get_userbyid(nspowner)
    FROM pg_catalog.pg_namespace
    WHERE nspname = 'nkawari_internal'
  ) <> 'ai_studio_admin' THEN
    RAISE EXCEPTION 'Propriétaire réel de nkawari_internal invalide (attendu: ai_studio_admin)';
  END IF;
END $$;

-- =============================================================================
-- 3. COLONNES DE TRANSITION NULLABLE (compatible routes actuelles avant A2.2b-2.3)
-- =============================================================================
ALTER TABLE public.financial_accounts
  ADD COLUMN IF NOT EXISTS scope_id INTEGER NULL;

ALTER TABLE public.transactions
  ADD COLUMN IF NOT EXISTS scope_id          INTEGER NULL,
  ADD COLUMN IF NOT EXISTS personal_space_id INTEGER NULL,
  ADD COLUMN IF NOT EXISTS reference_code    TEXT NULL,
  ADD COLUMN IF NOT EXISTS transfer_id       INTEGER NULL;

-- =============================================================================
-- 4. CLÉS UNIQUES PARENTES COMPOSITES
-- =============================================================================
ALTER TABLE public.personal_spaces
  ADD CONSTRAINT uq_personal_spaces_id_user UNIQUE (id, user_id);

ALTER TABLE public.business_spaces
  ADD CONSTRAINT uq_business_spaces_id_user UNIQUE (id, user_id);

ALTER TABLE public.activities
  ADD CONSTRAINT uq_activities_id_business_space UNIQUE (id, business_space_id);

ALTER TABLE public.financial_accounts
  ADD CONSTRAINT uq_financial_accounts_id_user UNIQUE (id, user_id),
  ADD CONSTRAINT uq_financial_accounts_id_user_space_scope UNIQUE (id, user_id, space_type, scope_id);

ALTER TABLE public.transactions
  ADD CONSTRAINT uq_transactions_id_user UNIQUE (id, user_id);

-- =============================================================================
-- 4b. REMPLACEMENT VÉRIFIÉ DES CLÉS ÉTRANGÈRES user_id ET ESPACES (CASCADE -> RESTRICT)
-- =============================================================================
DO $$
DECLARE
  v_tbl              TEXT;
  v_col              TEXT;
  v_parent           TEXT;
  v_spec             TEXT[];
  v_canonical        TEXT;
  v_alt_name         TEXT;
  v_tmp_name         TEXT;
  v_con_count        INTEGER;
  v_con_name         TEXT;
  v_deltype          "char";
  v_convalidated     BOOLEAN;
  v_conkey           SMALLINT[];
  v_confkey          SMALLINT[];
  v_conkey_len       INTEGER;
  v_confkey_len      INTEGER;
  v_col_attnum       SMALLINT;
  v_user_attnum      SMALLINT;
  v_parent_id_attnum SMALLINT;
BEGIN
  SELECT a.attnum INTO v_parent_id_attnum
  FROM pg_catalog.pg_attribute a
  JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relname = 'users' AND a.attname = 'id' AND a.attnum > 0 AND NOT a.attisdropped;

  IF v_parent_id_attnum IS NULL THEN
    RAISE EXCEPTION 'Étape 4b : colonne public.users.id introuvable';
  END IF;

  FOREACH v_tbl IN ARRAY ARRAY['personal_spaces', 'business_spaces', 'financial_accounts', 'transactions'] LOOP
    v_canonical := v_tbl || '_user_id_users_id_fk';

    SELECT a.attnum INTO v_user_attnum
    FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = v_tbl AND a.attname = 'user_id' AND a.attnum > 0 AND NOT a.attisdropped;

    IF v_user_attnum IS NULL THEN
      RAISE EXCEPTION 'Étape 4b : colonne public.%.user_id introuvable', v_tbl;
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
      AND cp.relname = 'users'
      AND con.contype = 'f'
      AND v_user_attnum = ANY(con.conkey::smallint[]);

    IF v_con_count <> 1 THEN
      RAISE EXCEPTION 'Étape 4b : identité incertaine sur FK %.user_id -> users(id) (count=%)',
        v_tbl, v_con_count;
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
      AND cp.relname = 'users'
      AND con.contype = 'f'
      AND v_user_attnum = ANY(con.conkey::smallint[]);

    IF pg_catalog.cardinality(v_conkey) IS DISTINCT FROM v_conkey_len
       OR pg_catalog.cardinality(v_confkey) IS DISTINCT FROM v_confkey_len
       OR v_conkey IS DISTINCT FROM ARRAY[v_user_attnum]::SMALLINT[]
       OR v_confkey IS DISTINCT FROM ARRAY[v_parent_id_attnum]::SMALLINT[]
       OR v_con_name NOT IN (v_canonical, v_tbl || '_user_id_fkey') THEN
      RAISE EXCEPTION 'Étape 4b : identité incertaine sur FK %.user_id -> users(id) (name=%, conkey=%, confkey=%)',
        v_tbl, v_con_name, v_conkey, v_confkey;
    END IF;

    IF v_deltype <> 'r' OR v_con_name <> v_canonical OR NOT v_convalidated THEN
      EXECUTE pg_catalog.format('ALTER TABLE public.%I DROP CONSTRAINT %I', v_tbl, v_con_name);
      EXECUTE pg_catalog.format(
        'ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE RESTRICT',
        v_tbl, v_canonical
      );
    END IF;
  END LOOP;

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint con
    JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_catalog.pg_class cp ON cp.oid = con.confrelid
    JOIN pg_catalog.pg_namespace np ON np.oid = cp.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname IN ('personal_spaces', 'business_spaces', 'financial_accounts', 'transactions')
      AND con.contype = 'f'
      AND np.nspname = 'public'
      AND cp.relname = 'users'
      AND (con.confdeltype <> 'r' OR NOT con.convalidated)
  ) THEN
    RAISE EXCEPTION 'Étape 4b : une contrainte user_id -> users(id) conserve un comportement non-RESTRICT ou non validé';
  END IF;

  -- Remplacement contrôlé et sans fenêtre non protégée des 3 relations espaces
  -- Ordre topologique enfant -> parent : transactions -> financial_accounts -> spaces
  FOREACH v_spec SLICE 1 IN ARRAY ARRAY[
    ARRAY['transactions', 'business_space_id', 'business_spaces'],
    ARRAY['financial_accounts', 'business_space_id', 'business_spaces'],
    ARRAY['financial_accounts', 'personal_space_id', 'personal_spaces']
  ] LOOP
    v_tbl       := v_spec[1];
    v_col       := v_spec[2];
    v_parent    := v_spec[3];
    v_canonical := v_tbl || '_' || v_col || '_' || v_parent || '_id_fk';
    v_alt_name  := v_tbl || '_' || v_col || '_fkey';
    v_tmp_name  := 'tmp_restrict_' || v_tbl || '_' || v_col;

    SELECT a.attnum INTO v_col_attnum
    FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = v_tbl AND a.attname = v_col AND a.attnum > 0 AND NOT a.attisdropped;

    SELECT a.attnum INTO v_parent_id_attnum
    FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = v_parent AND a.attname = 'id' AND a.attnum > 0 AND NOT a.attisdropped;

    IF v_col_attnum IS NULL OR v_parent_id_attnum IS NULL THEN
      RAISE EXCEPTION 'Étape 4b : colonne attendue introuvable sur %.% ou %(id)', v_tbl, v_col, v_parent;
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
      RAISE EXCEPTION 'Étape 4b : nombre de contraintes FK ambigu sur %.% -> % (trouvé: %)',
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

    IF pg_catalog.cardinality(v_conkey) IS DISTINCT FROM v_conkey_len
       OR pg_catalog.cardinality(v_confkey) IS DISTINCT FROM v_confkey_len
       OR v_conkey IS DISTINCT FROM ARRAY[v_col_attnum]::SMALLINT[]
       OR v_confkey IS DISTINCT FROM ARRAY[v_parent_id_attnum]::SMALLINT[] THEN
      RAISE EXCEPTION 'Étape 4b : signature de colonnes inattendue sur % (%.% -> % ; conkey=%, confkey=%)',
        v_con_name, v_tbl, v_col, v_parent, v_conkey, v_confkey;
    END IF;
    IF v_con_name NOT IN (v_canonical, v_alt_name) THEN
      RAISE EXCEPTION 'Étape 4b : nom de contrainte non autorisé sur %.% (%) — suppression refusée',
        v_tbl, v_col, v_con_name;
    END IF;
    IF v_deltype NOT IN ('c', 'r') THEN
      RAISE EXCEPTION 'Étape 4b : action ON DELETE inattendue (%) sur contrainte %',
        v_deltype, v_con_name;
    END IF;

    IF EXISTS (
      SELECT 1
      FROM pg_catalog.pg_constraint con
      JOIN pg_catalog.pg_class c ON c.oid = con.conrelid
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relname = v_tbl
        AND con.conname = v_tmp_name
    ) THEN
      RAISE EXCEPTION 'Étape 4b : nom temporaire % déjà présent sur %', v_tmp_name, v_tbl;
    END IF;

    -- Ajout de la protection ON DELETE RESTRICT AVANT suppression de l'ancienne contrainte
    IF v_deltype = 'r' AND v_con_name = v_canonical THEN
      IF NOT v_convalidated THEN
        EXECUTE pg_catalog.format('ALTER TABLE public.%I VALIDATE CONSTRAINT %I', v_tbl, v_canonical);
      END IF;
    ELSIF v_deltype = 'r' AND v_con_name <> v_canonical THEN
      EXECUTE pg_catalog.format('ALTER TABLE public.%I RENAME CONSTRAINT %I TO %I', v_tbl, v_con_name, v_canonical);
      IF NOT v_convalidated THEN
        EXECUTE pg_catalog.format('ALTER TABLE public.%I VALIDATE CONSTRAINT %I', v_tbl, v_canonical);
      END IF;
    ELSIF v_con_name <> v_canonical THEN
      EXECUTE pg_catalog.format(
        'ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES public.%I(id) ON DELETE RESTRICT',
        v_tbl, v_canonical, v_col, v_parent
      );
      EXECUTE pg_catalog.format('ALTER TABLE public.%I DROP CONSTRAINT %I', v_tbl, v_con_name);
    ELSE
      EXECUTE pg_catalog.format(
        'ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES public.%I(id) ON DELETE RESTRICT',
        v_tbl, v_tmp_name, v_col, v_parent
      );
      EXECUTE pg_catalog.format('ALTER TABLE public.%I DROP CONSTRAINT %I', v_tbl, v_con_name);
      EXECUTE pg_catalog.format('ALTER TABLE public.%I RENAME CONSTRAINT %I TO %I', v_tbl, v_tmp_name, v_canonical);
    END IF;

    -- Assertion immédiate post-remplacement pour la relation traitée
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
      RAISE EXCEPTION 'Étape 4b post-contrôle : nombre de contraintes invalide sur %.% (count=%)',
        v_tbl, v_col, v_con_count;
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

    IF v_con_name <> v_canonical
       OR v_deltype <> 'r'
       OR NOT v_convalidated
       OR pg_catalog.cardinality(v_conkey) IS DISTINCT FROM v_conkey_len
       OR pg_catalog.cardinality(v_confkey) IS DISTINCT FROM v_confkey_len
       OR v_conkey IS DISTINCT FROM ARRAY[v_col_attnum]::SMALLINT[]
       OR v_confkey IS DISTINCT FROM ARRAY[v_parent_id_attnum]::SMALLINT[] THEN
      RAISE EXCEPTION 'Étape 4b post-contrôle : échec de protection ON DELETE RESTRICT sur %.% (name=%, deltype=%, validated=%, conkey=%, confkey=%)',
        v_tbl, v_col, v_con_name, v_deltype, v_convalidated, v_conkey, v_confkey;
    END IF;
  END LOOP;

  IF EXISTS (
    SELECT 1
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
        (c.relname = 'financial_accounts' AND cp.relname IN ('personal_spaces', 'business_spaces'))
        OR (c.relname = 'transactions' AND cp.relname = 'business_spaces')
      )
  ) THEN
    RAISE EXCEPTION 'Étape 4b post-contrôle : une contrainte espace conserve un comportement non-RESTRICT ou non validé';
  END IF;
END $$;

-- =============================================================================
-- 5. CRÉATION DES TABLES (document_counters, transfers, archive ACT privée)
-- =============================================================================
CREATE TABLE public.document_counters (
  id                SERIAL PRIMARY KEY,
  user_id           INTEGER NOT NULL,
  space_type        TEXT NOT NULL,
  scope_id          INTEGER NOT NULL,
  personal_space_id INTEGER NULL,
  business_space_id INTEGER NULL,
  doc_type          TEXT NOT NULL,
  year              INTEGER NOT NULL,
  last_value        INTEGER NOT NULL DEFAULT 0,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT uq_document_counters_scope UNIQUE (user_id, space_type, scope_id, doc_type, year),
  CONSTRAINT chk_document_counters_space CHECK (
    (space_type = 'PERSONAL' AND personal_space_id = scope_id AND business_space_id IS NULL) OR
    (space_type = 'BUSINESS' AND business_space_id = scope_id AND personal_space_id IS NULL)
  ),
  CONSTRAINT chk_document_counters_domain CHECK (
    (doc_type IN ('NW', 'TRF') AND year BETWEEN 2000 AND 9999) OR
    (doc_type = 'ACT' AND space_type = 'BUSINESS' AND year = 0)
  ),
  CONSTRAINT chk_document_counters_last_value CHECK (last_value BETWEEN 0 AND 999999),
  CONSTRAINT fk_dc_user FOREIGN KEY (user_id)
    REFERENCES public.users(id) ON DELETE RESTRICT,
  CONSTRAINT fk_dc_personal FOREIGN KEY (personal_space_id, user_id)
    REFERENCES public.personal_spaces(id, user_id) ON DELETE RESTRICT,
  CONSTRAINT fk_dc_business FOREIGN KEY (business_space_id, user_id)
    REFERENCES public.business_spaces(id, user_id) ON DELETE RESTRICT
);
ALTER TABLE public.document_counters OWNER TO ai_studio_admin;

CREATE TABLE public.transfers (
  id                       SERIAL PRIMARY KEY,
  user_id                  INTEGER NOT NULL,
  source_space_type        TEXT NOT NULL,
  source_scope_id          INTEGER NOT NULL,
  source_personal_space_id INTEGER NULL,
  source_business_space_id INTEGER NULL,
  source_account_id        INTEGER NOT NULL,
  target_account_id        INTEGER NOT NULL,
  transfer_group_id        UUID NOT NULL,
  reference_code           TEXT NOT NULL,
  amount                   NUMERIC(18, 2) NOT NULL,
  currency                 TEXT NOT NULL,
  label                    TEXT NOT NULL,
  occurred_at              TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  created_at               TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT uq_transfers_transfer_group_id UNIQUE (transfer_group_id),
  CONSTRAINT uq_transfers_id_group_user UNIQUE (id, transfer_group_id, user_id),
  CONSTRAINT uq_transfers_scope_reference_code UNIQUE (user_id, source_space_type, source_scope_id, reference_code),
  CONSTRAINT chk_transfers_distinct_accounts CHECK (source_account_id <> target_account_id),
  CONSTRAINT chk_transfers_amount_positive CHECK (amount > 0),
  CONSTRAINT chk_transfers_source_space CHECK (
    (source_space_type = 'PERSONAL' AND source_personal_space_id = source_scope_id AND source_business_space_id IS NULL) OR
    (source_space_type = 'BUSINESS' AND source_business_space_id = source_scope_id AND source_personal_space_id IS NULL)
  ),
  CONSTRAINT chk_transfers_reference_strict CHECK (
    CASE
      WHEN occurred_at IS NULL OR reference_code IS NULL THEN FALSE
      WHEN NOT pg_catalog.isfinite(occurred_at) THEN FALSE
      WHEN reference_code !~ '^TRF-[0-9]{4}-[0-9]{6}$' THEN FALSE
      WHEN pg_catalog.substring(reference_code, 5, 4)::INTEGER NOT BETWEEN 2000 AND 9999 THEN FALSE
      WHEN pg_catalog.substring(reference_code, 10, 6)::INTEGER < 1 THEN FALSE
      WHEN pg_catalog.substring(reference_code, 5, 4)::INTEGER
           = EXTRACT(YEAR FROM (occurred_at AT TIME ZONE 'UTC'))::INTEGER THEN TRUE
      ELSE FALSE
    END
  )
);
ALTER TABLE public.transfers OWNER TO ai_studio_admin;

CREATE TABLE nkawari_internal.activities_code_archive (
  archive_id        BIGSERIAL PRIMARY KEY,
  activity_id       INTEGER NOT NULL UNIQUE,
  business_space_id INTEGER NOT NULL,
  user_id           INTEGER NOT NULL,
  raw_code_before   TEXT NOT NULL,
  normalized_code   TEXT NOT NULL,
  archived_at       TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now()
);
ALTER TABLE nkawari_internal.activities_code_archive OWNER TO ai_studio_admin;
REVOKE ALL ON TABLE nkawari_internal.activities_code_archive FROM PUBLIC, ai_studio_app_user;

-- =============================================================================
-- 6. ARCHIVE ACT + NORMALISATION + BACKFILL DÉTERMINISTE
-- =============================================================================
-- 6a. Archive & normalisation des codes ACT (ACT-IMP conservé intact)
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
JOIN public.business_spaces bs ON bs.id = a.business_space_id;

UPDATE public.activities
SET code = pg_catalog.upper(pg_catalog.btrim(code))
WHERE code <> pg_catalog.upper(pg_catalog.btrim(code));

-- 6b. Backfill scope_id & personal_space_id
UPDATE public.financial_accounts
SET scope_id = CASE
  WHEN space_type = 'PERSONAL' THEN personal_space_id
  ELSE business_space_id
END
WHERE scope_id IS DISTINCT FROM (
  CASE
    WHEN space_type = 'PERSONAL' THEN personal_space_id
    ELSE business_space_id
  END
);

UPDATE public.transactions t
SET personal_space_id = fa.personal_space_id,
    scope_id          = fa.scope_id
FROM public.financial_accounts fa
WHERE fa.id = t.account_id
  AND (
    t.personal_space_id IS DISTINCT FROM fa.personal_space_id
    OR t.scope_id IS DISTINCT FROM fa.scope_id
  );

-- 6c. Backfill des transferts historiques -> public.transfers (TRF-YYYY-NNNNNN, espace source)
WITH hist_trf AS (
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
    ) AS seq_no
  FROM public.transactions deb
  JOIN public.transactions crd
    ON crd.transfer_group_id = deb.transfer_group_id
   AND crd.direction = 'CREDIT'
  WHERE deb.transfer_group_id IS NOT NULL
    AND deb.direction = 'DEBIT'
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
FROM hist_trf;

UPDATE public.transactions t
SET transfer_id = tr.id
FROM public.transfers tr
WHERE tr.transfer_group_id = t.transfer_group_id
  AND t.transfer_id IS DISTINCT FROM tr.id;

-- -----------------------------------------------------------------------------
-- BLOC 2 — PRÉCONTRÔLE BLOQUANT SCOPE, SPACE_TYPE NON NULL, USER_ID ET OCCURRED_AT
--           IMMÉDIATEMENT AVANT LE BACKFILL NW (ÉTAPE 6d)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_bad              BIGINT;
  v_null_occurred    BIGINT;
  v_null_occ_no_ref  BIGINT;
  v_invalid_occ_year BIGINT;
BEGIN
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
  LEFT JOIN public.personal_spaces ps   ON ps.id = t.personal_space_id AND ps.user_id = t.user_id
  LEFT JOIN public.business_spaces bs   ON bs.id = t.business_space_id AND bs.user_id = t.user_id
  WHERE t.scope_id IS NULL
     OR t.occurred_at IS NULL
     OR (CASE
           WHEN t.occurred_at IS NULL THEN FALSE
           WHEN NOT pg_catalog.isfinite(t.occurred_at) THEN TRUE
           WHEN EXTRACT(YEAR FROM (t.occurred_at AT TIME ZONE 'UTC'))::INTEGER NOT BETWEEN 2000 AND 9999 THEN TRUE
           ELSE FALSE
         END)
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

  IF v_null_occurred > 0 THEN
    RAISE EXCEPTION
      'Précontrôle pré-backfill NW (avant étape 6d) : % transaction(s) avec occurred_at IS NULL (dont % sans reference_code) — correction explicite requise, aucune reconstruction automatique',
      v_null_occurred, v_null_occ_no_ref;
  END IF;
  IF v_invalid_occ_year > 0 THEN
    RAISE EXCEPTION
      'Précontrôle pré-backfill NW (avant étape 6d) : % transaction(s) avec occurred_at non fini ou année UTC hors [2000..9999]',
      v_invalid_occ_year;
  END IF;
  IF v_bad > 0 THEN
    RAISE EXCEPTION
      'Précontrôle scope pré-backfill NW (avant étape 6d) : % transaction(s) incohérente(s) ou scope_id NULL',
      v_bad;
  END IF;
END $$;

-- 6d. Backfill des références NW sur transactions en tenant compte des NW existantes
WITH existing_max AS (
  SELECT
    t.user_id,
    t.space_type,
    t.scope_id,
    EXTRACT(YEAR FROM (t.occurred_at AT TIME ZONE 'UTC'))::INTEGER AS year_utc,
    COALESCE(MAX(pg_catalog.substring(t.reference_code, 9, 6)::INTEGER), 0) AS base_seq
  FROM public.transactions t
  WHERE t.reference_code IS NOT NULL
  GROUP BY t.user_id, t.space_type, t.scope_id,
           EXTRACT(YEAR FROM (t.occurred_at AT TIME ZONE 'UTC'))::INTEGER
),
ranked_missing AS (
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
)
UPDATE public.transactions t
SET reference_code = 'NW-' || r.year_utc::TEXT || '-' ||
                     pg_catalog.lpad((COALESCE(e.base_seq, 0) + r.rn)::TEXT, 6, '0')
FROM ranked_missing r
LEFT JOIN existing_max e
  ON e.user_id = r.user_id
 AND e.space_type = r.space_type
 AND e.scope_id = r.scope_id
 AND e.year_utc = r.year_utc
WHERE t.id = r.id;

-- 6e. Backfill des compteurs document_counters : NW, TRF et ACT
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
         EXTRACT(YEAR FROM (t.occurred_at AT TIME ZONE 'UTC'))::INTEGER;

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
         EXTRACT(YEAR FROM (tr.occurred_at AT TIME ZONE 'UTC'))::INTEGER;

-- Backfill ACT : tient compte des ACT-01, ACT-02... existants ; conserve ACT-IMP et codes personnalisés ;
-- n'insère pas de compteur à 0 (un espace n'ayant que ACT-IMP démarrera automatiquement à ACT-01)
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
) > 0;

-- =============================================================================
-- 7. CONTRAINTES PHASE TRANSITOIRE
-- =============================================================================
ALTER TABLE public.activities
  ALTER COLUMN code SET NOT NULL,
  ADD CONSTRAINT chk_activities_code_normalized_format CHECK (
    code IS NOT NULL
    AND code = pg_catalog.upper(pg_catalog.btrim(code))
    AND code ~ '^[A-Z0-9][A-Z0-9-]{0,14}[A-Z0-9]$'
    AND code !~ '^ACT-0+$'
    AND code !~ '^ACT-[0-9]$'
  );

DO $$
DECLARE
  v_idx_rec  RECORD;
  v_key1     TEXT;
  v_key2     TEXT;
BEGIN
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

  IF NOT FOUND THEN
    EXECUTE $sql$
      CREATE UNIQUE INDEX uq_activities_business_space_code_norm
        ON public.activities (business_space_id, pg_catalog.upper(pg_catalog.btrim(code)))
    $sql$;
  ELSE
    IF v_idx_rec.relkind NOT IN ('i', 'I') THEN
      RAISE EXCEPTION 'Étape 7 : public.uq_activities_business_space_code_norm existe mais n''est pas un index';
    END IF;
    v_key1 := pg_catalog.regexp_replace(pg_catalog.pg_get_indexdef(v_idx_rec.oid, 1, true), '\s+', '', 'g');
    v_key2 := pg_catalog.regexp_replace(pg_catalog.pg_get_indexdef(v_idx_rec.oid, 2, true), '\s+', '', 'g');
    IF v_idx_rec.table_name IS DISTINCT FROM 'activities'
       OR v_idx_rec.am_name IS DISTINCT FROM 'btree'
       OR v_idx_rec.indisunique IS DISTINCT FROM TRUE
       OR v_idx_rec.indisvalid IS DISTINCT FROM TRUE
       OR v_idx_rec.indisready IS DISTINCT FROM TRUE
       OR v_idx_rec.indnatts IS DISTINCT FROM 2
       OR v_idx_rec.indnkeyatts IS DISTINCT FROM 2
       OR v_idx_rec.has_pred IS DISTINCT FROM FALSE
       OR v_key1 IS DISTINCT FROM 'business_space_id'
       OR v_key2 NOT IN ('upper(btrim(code))', '(upper(btrim(code)))', 'pg_catalog.upper(pg_catalog.btrim(code))', '(pg_catalog.upper(pg_catalog.btrim(code)))') THEN
      RAISE EXCEPTION 'Étape 7 : index préexistant public.uq_activities_business_space_code_norm incompatible (actuel: %)',
        COALESCE(v_idx_rec.index_def, '<inconnu>');
    END IF;
  END IF;
END $$;

ALTER TABLE public.transactions
  ADD CONSTRAINT chk_transactions_reference_format_nullable CHECK (
    reference_code IS NULL OR (
      CASE
        WHEN occurred_at IS NULL THEN FALSE
        WHEN NOT pg_catalog.isfinite(occurred_at) THEN FALSE
        WHEN reference_code !~ '^NW-[0-9]{4}-[0-9]{6}$' THEN FALSE
        WHEN pg_catalog.substring(reference_code, 4, 4)::INTEGER NOT BETWEEN 2000 AND 9999 THEN FALSE
        WHEN pg_catalog.substring(reference_code, 9, 6)::INTEGER < 1 THEN FALSE
        WHEN pg_catalog.substring(reference_code, 4, 4)::INTEGER
             = EXTRACT(YEAR FROM (occurred_at AT TIME ZONE 'UTC'))::INTEGER THEN TRUE
        ELSE FALSE
      END
    )
  );

DO $$
DECLARE
  v_idx_rec  RECORD;
  v_idx_pred TEXT;
BEGIN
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
      RAISE EXCEPTION 'Étape 7 : public.uq_transactions_scope_reference_code existe mais n''est pas un index';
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
      RAISE EXCEPTION 'Étape 7 : index préexistant public.uq_transactions_scope_reference_code incompatible (attendu UNIQUE partiel WHERE reference_code IS NOT NULL ; actuel: %)',
        COALESCE(v_idx_rec.index_def, '<inconnu>');
    END IF;
  END IF;
END $$;

-- =============================================================================
-- 8. ALLOCATEUR ATOMIQUE, RPC TRANSFERT ATOMIQUE & PROTECTIONS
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
  -- 1. Contexte d'identité applicatif obligatoire (garde-fou interne applicatif)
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

  -- 2. Contrôle des paramètres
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
  IF p_space_type NOT IN ('PERSONAL', 'BUSINESS') THEN
    RAISE EXCEPTION 'space_type invalide (%)', p_space_type USING ERRCODE = '23514';
  END IF;
  IF p_doc_type NOT IN ('NW', 'TRF', 'ACT') THEN
    RAISE EXCEPTION 'doc_type (%) exclu du périmètre A2.2b-1', p_doc_type USING ERRCODE = '23514';
  END IF;

  -- 3. Calcul exclusif de l'année UTC depuis p_occurred_at pour NW/TRF ; year = 0 pour ACT
  IF p_doc_type IN ('NW', 'TRF') THEN
    IF p_occurred_at IS NULL THEN
      RAISE EXCEPTION 'p_occurred_at obligatoire pour doc_type=%', p_doc_type USING ERRCODE = '22004';
    END IF;
    IF NOT pg_catalog.isfinite(p_occurred_at) THEN
      RAISE EXCEPTION 'p_occurred_at non fini interdit pour doc_type=%', p_doc_type USING ERRCODE = '23514';
    END IF;
    v_year := EXTRACT(YEAR FROM (p_occurred_at AT TIME ZONE 'UTC'))::INTEGER;
    IF v_year < 2000 OR v_year > 9999 THEN
      RAISE EXCEPTION 'Année UTC (%) hors plage [2000..9999]', v_year USING ERRCODE = '23514';
    END IF;
  ELSE
    IF p_space_type <> 'BUSINESS' THEN
      RAISE EXCEPTION 'Compteur ACT réservé aux espaces BUSINESS' USING ERRCODE = '23514';
    END IF;
    v_year := 0;
  END IF;

  -- 4. Verrouillage FOR KEY SHARE du périmètre détenu par p_user_id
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

  -- 5. UPSERT atomique sous identité SECURITY DEFINER (ai_studio_admin)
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
        USING ERRCODE = '23514';
    END IF;

    IF p_doc_type <> 'ACT' THEN
      RETURN p_doc_type || '-' || v_year::TEXT || '-' || pg_catalog.lpad(v_next::TEXT, 6, '0');
    END IF;

    -- Extension naturelle ACT-01..ACT-99 -> ACT-100+ (mot-clé SQL natif GREATEST)
    v_candidate := 'ACT-' || pg_catalog.lpad(
      v_next::TEXT,
      GREATEST(2, pg_catalog.length(v_next::TEXT)),
      '0'
    );

    -- Évite toute collision avec un code personnalisé ACT-NN déjà présent dans l'espace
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

-- Protection directe de public.document_counters
CREATE OR REPLACE FUNCTION public.fn_protect_document_counters()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF CURRENT_USER <> 'ai_studio_admin' THEN
    RAISE EXCEPTION 'Écriture directe sur public.document_counters interdite (rôle %)', CURRENT_USER
      USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_protect_document_counters() OWNER TO ai_studio_admin;
DROP TRIGGER IF EXISTS trg_document_counters_protect ON public.document_counters;
CREATE TRIGGER trg_document_counters_protect
  BEFORE INSERT OR UPDATE OR DELETE ON public.document_counters
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_protect_document_counters();

-- Protection directe de public.transfers
CREATE OR REPLACE FUNCTION public.fn_protect_transfers_direct_write()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF CURRENT_USER <> 'ai_studio_admin' THEN
    RAISE EXCEPTION 'Écriture ou mutation directe sur public.transfers interdite pour % ; utilisez fn_create_transfer_atomic()',
      CURRENT_USER
      USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.fn_protect_transfers_direct_write() OWNER TO ai_studio_admin;
DROP TRIGGER IF EXISTS trg_transfers_protect_direct_write ON public.transfers;
CREATE TRIGGER trg_transfers_protect_direct_write
  BEFORE INSERT OR UPDATE OR DELETE ON public.transfers
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_protect_transfers_direct_write();

-- Création atomique d'un transfert mono-devise (Modèle A) pour A2.2b-2.3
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
  v_ctx_uid_raw  TEXT;
  v_ctx_uid_big  BIGINT;
  v_src_acc      public.financial_accounts%ROWTYPE;
  v_dst_acc      public.financial_accounts%ROWTYPE;
  v_src_scope_id INTEGER;
  v_dst_scope_id INTEGER;
  v_balance      NUMERIC(18, 2);
  v_occurred     TIMESTAMPTZ := COALESCE(p_occurred_at, pg_catalog.now());
  v_clean_label  TEXT;
  v_trf_ref      TEXT;
  v_debit_ref    TEXT;
  v_credit_ref   TEXT;
  v_trf_id       INTEGER;
  v_alloc_order  RECORD;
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

  IF p_source_account_id IS NULL OR p_target_account_id IS NULL
     OR p_source_account_id = p_target_account_id
     OR p_amount IS NULL OR p_amount <= 0
     OR p_transfer_group_id IS NULL THEN
    RAISE EXCEPTION 'Paramètres de transfert invalides' USING ERRCODE = '23514';
  END IF;

  -- 2. ORDRE CANONIQUE NIVEAU 1 : Verrouillage déterministe des 2 comptes (ORDER BY id ASC FOR UPDATE)
  PERFORM fa.id
  FROM public.financial_accounts fa
  WHERE fa.id IN (p_source_account_id, p_target_account_id)
    AND fa.user_id = p_user_id
  ORDER BY fa.id ASC
  FOR UPDATE;

  SELECT * INTO v_src_acc FROM public.financial_accounts WHERE id = p_source_account_id AND user_id = p_user_id;
  SELECT * INTO v_dst_acc FROM public.financial_accounts WHERE id = p_target_account_id AND user_id = p_user_id;

  IF v_src_acc.id IS NULL OR v_dst_acc.id IS NULL THEN
    RAISE EXCEPTION 'Compte source ou destination introuvable ou inaccessible' USING ERRCODE = '42501';
  END IF;
  IF v_src_acc.is_archived OR v_dst_acc.is_archived THEN
    RAISE EXCEPTION 'Un compte archivé ne peut pas participer à un transfert' USING ERRCODE = '23514';
  END IF;
  IF v_src_acc.currency <> v_dst_acc.currency THEN
    RAISE EXCEPTION 'Devises différentes (% vs %) interdites (Modèle A mono-devise)',
      v_src_acc.currency, v_dst_acc.currency
      USING ERRCODE = '23514';
  END IF;

  v_src_scope_id := COALESCE(
    v_src_acc.scope_id,
    CASE WHEN v_src_acc.space_type = 'PERSONAL' THEN v_src_acc.personal_space_id ELSE v_src_acc.business_space_id END
  );
  v_dst_scope_id := COALESCE(
    v_dst_acc.scope_id,
    CASE WHEN v_dst_acc.space_type = 'PERSONAL' THEN v_dst_acc.personal_space_id ELSE v_dst_acc.business_space_id END
  );
  IF v_src_scope_id IS NULL OR v_dst_scope_id IS NULL THEN
    RAISE EXCEPTION 'Périmètre scope_id introuvable sur compte source ou destination' USING ERRCODE = '23514';
  END IF;

  -- Contrôle solde disponible (sous verrou FOR UPDATE déjà acquis)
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
      USING ERRCODE = '23514';
  END IF;

  -- 3. ORDRE CANONIQUE NIVEAU 2 : 3 allocations triées (space_type ASC, scope_id ASC, doc_type ASC)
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

  v_clean_label := COALESCE(NULLIF(pg_catalog.btrim(p_label), ''), 'Transfert interne entre comptes');

  -- 4. ORDRE CANONIQUE NIVEAU 3 : INSERT public.transfers (sous identité SECURITY DEFINER ai_studio_admin)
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

  -- 5. ORDRE CANONIQUE NIVEAU 4 : INSERT 2 jambes public.transactions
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

-- Privilèges minimaux : SELECT seul sur document_counters et transfers pour ai_studio_app_user
REVOKE ALL ON TABLE public.document_counters FROM PUBLIC, ai_studio_app_user;
GRANT SELECT ON TABLE public.document_counters TO ai_studio_app_user;

REVOKE ALL ON TABLE public.transfers FROM PUBLIC, ai_studio_app_user;
GRANT SELECT ON TABLE public.transfers TO ai_studio_app_user;

COMMIT;
