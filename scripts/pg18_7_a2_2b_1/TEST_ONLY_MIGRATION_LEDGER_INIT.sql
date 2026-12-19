-- =============================================================================
-- NKA WARI — A2.2b-1 / C.1 — SETUP-PLAN-05.3 (LOT A)
-- FICHIER : scripts/pg18_7_a2_2b_1/TEST_ONLY_MIGRATION_LEDGER_INIT.sql
-- OBJET   : Table de marqueurs de campagne dans nkawari_internal (propriétaire
--           ai_studio_admin, AUCUN accès PUBLIC ni ai_studio_app_user).
-- CIBLE   : Base jetable PostgreSQL 18.7 uniquement.
-- NOTE    : Ce marqueur enregistre l'étape, l'empreinte SHA-256 et le résumé
--           de postcondition. Pour les migrations historiques autonomes
--           (001/002/004/005/006 contenant déjà BEGIN/COMMIT), l'insertion
--           n'est PAS atomique avec leur transaction ; la sonde catalogue
--           objective de 03_run_migrations.sh sert de preuve structurelle.
-- STATUT  : PROPOSITION NON EXÉCUTÉE.
-- =============================================================================

BEGIN;

DO $$
BEGIN
  IF CURRENT_USER <> 'ai_studio_admin' THEN
    RAISE EXCEPTION 'campaign_migration_ledger : rôle ai_studio_admin requis (actuel: %)', CURRENT_USER;
  END IF;
  IF pg_catalog.current_database() !~ '^nkawari_pg18_test_[a-f0-9]{12}$' THEN
    RAISE EXCEPTION 'campaign_migration_ledger : base non jetable refusée (%)', pg_catalog.current_database();
  END IF;
END $$;

CREATE SCHEMA IF NOT EXISTS nkawari_internal AUTHORIZATION ai_studio_admin;
REVOKE ALL ON SCHEMA nkawari_internal FROM PUBLIC, ai_studio_app_user;

CREATE TABLE IF NOT EXISTS nkawari_internal.campaign_migration_ledger (
  step_id               TEXT PRIMARY KEY,
  kind                  TEXT NOT NULL CHECK (kind IN ('TX_MIGRATION', 'READONLY_PREFLIGHT', 'INDEX_NON_TX')),
  file_sha256           TEXT NOT NULL CHECK (file_sha256 ~ '^[0-9a-f]{64}$'),
  postcondition_summary TEXT NOT NULL,
  recorded_at_utc       TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now()
);

ALTER TABLE nkawari_internal.campaign_migration_ledger OWNER TO ai_studio_admin;
REVOKE ALL ON TABLE nkawari_internal.campaign_migration_ledger FROM PUBLIC, ai_studio_app_user;

COMMIT;
