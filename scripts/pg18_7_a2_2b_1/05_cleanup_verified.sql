\set ON_ERROR_STOP on
-- =============================================================================
-- NKA WARI — A2.2b-1 / C.1 — SETUP-PLAN-05.2 (LOT C)
-- FICHIER : scripts/pg18_7_a2_2b_1/05_cleanup_verified.sql
-- OBJET   : Nettoyage destructif SQL isolé et vérifié (zéro IF EXISTS,
--           zéro CASCADE, zéro division par zéro, provenance vérifiée AVANT
--           CHAQUE DROP DATABASE / DROP ROLE).
-- RÔLE    : postgres via socket Unix local uniquement
-- VARIABLES D'ENV REQUISES : EXP_SYSID, EXP_TAG, TARGET_DB (validées en Bash)
-- STATUT  : PROPOSITION NON EXÉCUTÉE
-- =============================================================================
\getenv exp_sysid EXP_SYSID
\getenv exp_tag EXP_TAG
\getenv target_db TARGET_DB

SELECT pg_catalog.set_config('nkawari.exp_sysid', :'exp_sysid', false) \g /dev/null
SELECT pg_catalog.set_config('nkawari.exp_tag',   :'exp_tag',   false) \g /dev/null
SELECT pg_catalog.set_config('nkawari.target_db', :'target_db', false) \g /dev/null

-- Étape 1 — Provenance cluster + base cible + 0 session active avant DROP DATABASE
DO $$
DECLARE
  v_exp_sysid TEXT := pg_catalog.current_setting('nkawari.exp_sysid', true);
  v_exp_tag   TEXT := pg_catalog.current_setting('nkawari.exp_tag', true);
  v_target_db TEXT := pg_catalog.current_setting('nkawari.target_db', true);
  v_obs_sysid TEXT;
  v_db_count  INTEGER;
  v_db_owner  TEXT;
  v_db_desc   TEXT;
  v_conns     INTEGER;
BEGIN
  IF v_exp_sysid IS NULL OR v_exp_sysid !~ '^[0-9]{15,22}$' THEN
    RAISE EXCEPTION 'Provenance cleanup : nkawari.exp_sysid absent ou invalide';
  END IF;
  IF v_exp_tag IS NULL OR v_exp_tag !~ '^NKAWARI_CAMPAIGN:nkawari-a22b1-c1-[0-9a-f]{32}:SYSID:[0-9]{15,22}$' THEN
    RAISE EXCEPTION 'Provenance cleanup : nkawari.exp_tag absent ou invalide';
  END IF;
  IF v_target_db IS NULL OR v_target_db !~ '^nkawari_pg18_test_[a-f0-9]{12}$' THEN
    RAISE EXCEPTION 'Provenance cleanup : nkawari.target_db absent ou invalide';
  END IF;

  SELECT system_identifier::text INTO v_obs_sysid FROM pg_catalog.pg_control_system();
  IF v_obs_sysid IS DISTINCT FROM v_exp_sysid THEN
    RAISE EXCEPTION 'Provenance cleanup : system_identifier divergent (observé=%, attendu=%)', v_obs_sysid, v_exp_sysid;
  END IF;

  SELECT COUNT(*)::INTEGER INTO v_db_count FROM pg_catalog.pg_database WHERE datname = v_target_db;
  IF v_db_count <> 1 THEN
    RAISE EXCEPTION 'Provenance cleanup : base % trouvée % fois (attendu: 1)', v_target_db, v_db_count;
  END IF;

  SELECT pg_catalog.pg_get_userbyid(d.datdba), pg_catalog.shobj_description(d.oid, 'pg_database')
    INTO v_db_owner, v_db_desc
  FROM pg_catalog.pg_database AS d
  WHERE d.datname = v_target_db;

  IF v_db_owner IS DISTINCT FROM 'ai_studio_admin' THEN
    RAISE EXCEPTION 'Provenance cleanup : propriétaire base inattendu (%)', v_db_owner;
  END IF;
  IF v_db_desc IS DISTINCT FROM v_exp_tag THEN
    RAISE EXCEPTION 'Provenance cleanup : étiquette base divergente';
  END IF;

  SELECT COUNT(*)::INTEGER INTO v_conns
  FROM pg_catalog.pg_stat_activity
  WHERE datname = v_target_db AND pid <> pg_catalog.pg_backend_pid();
  IF v_conns <> 0 THEN
    RAISE EXCEPTION 'Provenance cleanup : % connexions actives subsistent sur %', v_conns, v_target_db;
  END IF;
END $$;

SELECT pg_catalog.quote_ident(pg_catalog.current_setting('nkawari.target_db', false)) AS drop_db_ident \gset
DROP DATABASE :drop_db_ident;

DO $$
DECLARE
  v_target_db TEXT := pg_catalog.current_setting('nkawari.target_db', false);
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_database WHERE datname = v_target_db) THEN
    RAISE EXCEPTION 'Post-cleanup : base % encore présente', v_target_db;
  END IF;
END $$;

-- Étape 2a — Provenance indépendante avant DROP ROLE ai_studio_app_user
DO $$
DECLARE
  v_exp_sysid TEXT := pg_catalog.current_setting('nkawari.exp_sysid', true);
  v_exp_tag   TEXT := pg_catalog.current_setting('nkawari.exp_tag', true);
  v_obs_sysid TEXT;
  v_role_cnt  INTEGER;
  v_role_oid  OID;
  v_role_desc TEXT;
  v_dep_cnt   INTEGER;
BEGIN
  SELECT system_identifier::text INTO v_obs_sysid FROM pg_catalog.pg_control_system();
  IF v_obs_sysid IS DISTINCT FROM v_exp_sysid THEN
    RAISE EXCEPTION 'Provenance rôle app : system_identifier divergent';
  END IF;
  SELECT COUNT(*)::INTEGER INTO v_role_cnt FROM pg_catalog.pg_roles WHERE rolname = 'ai_studio_app_user';
  IF v_role_cnt <> 1 THEN
    RAISE EXCEPTION 'Provenance rôle app : ai_studio_app_user trouvé % fois (attendu: 1)', v_role_cnt;
  END IF;
  SELECT oid, pg_catalog.shobj_description(oid, 'pg_authid')
    INTO v_role_oid, v_role_desc
  FROM pg_catalog.pg_roles
  WHERE rolname = 'ai_studio_app_user';
  IF v_role_desc IS DISTINCT FROM v_exp_tag THEN
    RAISE EXCEPTION 'Provenance rôle app : étiquette divergente sur ai_studio_app_user';
  END IF;
  SELECT COUNT(*)::INTEGER INTO v_dep_cnt
  FROM pg_catalog.pg_shdepend
  WHERE refclassid = 'pg_authid'::regclass AND refobjid = v_role_oid;
  IF v_dep_cnt <> 0 THEN
    RAISE EXCEPTION 'Provenance rôle app : % dépendances pg_shdepend restantes sur ai_studio_app_user', v_dep_cnt;
  END IF;
END $$;

DROP ROLE ai_studio_app_user;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'ai_studio_app_user') THEN
    RAISE EXCEPTION 'Post-cleanup : ai_studio_app_user encore présent';
  END IF;
END $$;

-- Étape 2b — Provenance indépendante avant DROP ROLE ai_studio_admin
DO $$
DECLARE
  v_exp_sysid TEXT := pg_catalog.current_setting('nkawari.exp_sysid', true);
  v_exp_tag   TEXT := pg_catalog.current_setting('nkawari.exp_tag', true);
  v_obs_sysid TEXT;
  v_role_cnt  INTEGER;
  v_role_oid  OID;
  v_role_desc TEXT;
  v_dep_cnt   INTEGER;
BEGIN
  SELECT system_identifier::text INTO v_obs_sysid FROM pg_catalog.pg_control_system();
  IF v_obs_sysid IS DISTINCT FROM v_exp_sysid THEN
    RAISE EXCEPTION 'Provenance rôle admin : system_identifier divergent';
  END IF;
  SELECT COUNT(*)::INTEGER INTO v_role_cnt FROM pg_catalog.pg_roles WHERE rolname = 'ai_studio_admin';
  IF v_role_cnt <> 1 THEN
    RAISE EXCEPTION 'Provenance rôle admin : ai_studio_admin trouvé % fois (attendu: 1)', v_role_cnt;
  END IF;
  SELECT oid, pg_catalog.shobj_description(oid, 'pg_authid')
    INTO v_role_oid, v_role_desc
  FROM pg_catalog.pg_roles
  WHERE rolname = 'ai_studio_admin';
  IF v_role_desc IS DISTINCT FROM v_exp_tag THEN
    RAISE EXCEPTION 'Provenance rôle admin : étiquette divergente sur ai_studio_admin';
  END IF;
  SELECT COUNT(*)::INTEGER INTO v_dep_cnt
  FROM pg_catalog.pg_shdepend
  WHERE refclassid = 'pg_authid'::regclass AND refobjid = v_role_oid;
  IF v_dep_cnt <> 0 THEN
    RAISE EXCEPTION 'Provenance rôle admin : % dépendances pg_shdepend restantes sur ai_studio_admin', v_dep_cnt;
  END IF;
END $$;

DROP ROLE ai_studio_admin;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'ai_studio_admin') THEN
    RAISE EXCEPTION 'Post-cleanup : ai_studio_admin encore présent';
  END IF;
END $$;
