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
--   4. Intègre les 3 correctifs PostgreSQL 18.7 validés lors de la campagne isolée 51/51 :
--      - pg_catalog.substring(expr, start, len) (aucun FROM ... FOR) ;
--      - détection dynamique pg_attribute + EXECUTE pour transactions.reference_code ;
--      - expressions CASE protégées contre les conversions 22P02.
-- =============================================================================

BEGIN READ ONLY;

DO $$
DECLARE
  v_pg_ver_num       INTEGER;
  v_bad              BIGINT;
  v_null_occurred    BIGINT;
  v_invalid_occ_year BIGINT;
  v_max_seq          BIGINT;
  v_has_ref_col      BOOLEAN;
  v_has_scope_col    BOOLEAN;
  v_has_dc_table     BOOLEAN;
  v_has_trf_table    BOOLEAN;
  v_has_rev_idx      BOOLEAN;
  v_sql              TEXT;
BEGIN
  -- ---------------------------------------------------------------------------
  -- 0. VERSION POSTGRESQL 18 & RÔLES / PRIVILÈGES
  -- ---------------------------------------------------------------------------
  v_pg_ver_num := pg_catalog.current_setting('server_version_num')::INTEGER;
  IF v_pg_ver_num < 180000 THEN
    RAISE EXCEPTION 'Précontrôle 0.1 : PostgreSQL >= 18 requis (détecté: %)',
      pg_catalog.version();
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

  -- Vérification de l'index unique partiel uq_transactions_reversal_of_id (0001) et absence de doublon
  SELECT EXISTS (
    SELECT 1 FROM pg_catalog.pg_indexes i
    WHERE i.schemaname = 'public'
      AND i.tablename = 'transactions'
      AND i.indexname = 'uq_transactions_reversal_of_id'
  ) INTO v_has_rev_idx;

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
  IF NOT v_has_rev_idx THEN
    RAISE NOTICE 'Information 0.4 : index uq_transactions_reversal_of_id absent (appliquer drizzle/0001_uq_transactions_reversal_of_id.sql si nécessaire).';
  END IF;

  -- Détection dynamique des colonnes/tables A2.2b-1 sur base pré-Phase 1 vs post-Phase 1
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

  RAISE NOTICE 'PREFLIGHT READONLY OK : version_num=%, ref_col=%, scope_col=%, dc_table=%, trf_table=%',
    v_pg_ver_num, v_has_ref_col, v_has_scope_col, v_has_dc_table, v_has_trf_table;
END $$;

ROLLBACK;
