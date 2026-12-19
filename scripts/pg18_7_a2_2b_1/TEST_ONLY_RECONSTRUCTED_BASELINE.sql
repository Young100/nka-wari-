\set ON_ERROR_STOP on
-- =============================================================================
-- NKA WARI — A2.2b-1 / C.1 — SETUP-PLAN-05.2 (LOT D)
-- NOM     : TEST_ONLY_RECONSTRUCTED_BASELINE
-- FICHIER : scripts/pg18_7_a2_2b_1/TEST_ONLY_RECONSTRUCTED_BASELINE.sql
-- =============================================================================
-- AVERTISSEMENT CRITIQUE :
--   CE FICHIER N'EST PAS UNE BASELINE HISTORIQUE CERTIFIÉE.
--   Le dépôt ne contient ni `.git`, ni `drizzle/0000_*.sql`, ni dump SQL
--   historique de référence. Ce DDL est STRICTEMENT RECONSTRUIT pour les
--   besoins de test isolé à partir des sources disponibles :
--     - src/db/schema.ts (lignes 16–263, 383–417)
--     - src/db/sql/a2_2b_1/000_preflight_readonly.sql
--     - src/db/sql/a2_2b_1/001_phase1_foundation.sql
--     - src/db/sql/a2_2b_1/002_phase2_backfill_and_constraints.sql
--     - drizzle/0001_uq_transactions_reversal_of_id.sql
--   NE JAMAIS EXÉCUTER SUR STAGING, PRODUCTION OU CLOUD SQL.
--   STATUT : PROPOSITION NON EXÉCUTÉE.
-- =============================================================================
-- DIFFÉRENCES NON PROUVÉES / HYPOTHÈSES DOCUMENTÉES :
--   H1. Noms des contraintes UNIQUE (`users_uid_unique`,
--       `personal_spaces_user_id_unique`) suivent la convention Drizzle ORM ;
--       une base historique créée hors Drizzle pourrait utiliser `*_key`.
--   H2. `personal_spaces.created_at`, `business_spaces.created_at`,
--       `activities.created_at`, `financial_accounts.created_at`,
--       `transactions.occurred_at`, `transactions.created_at`,
--       `users.created_at`, `users.updated_at` utilisent `DEFAULT now()`.
--   H3. `transactions.account_id` est déclaré `ON DELETE RESTRICT` dès la
--       baseline (exigé dès `PRE_PHASE1` par `000_preflight_readonly.sql`).
--   H4. Les 3 FK espaces (`transactions.business_space_id`,
--       `financial_accounts.business_space_id`,
--       `financial_accounts.personal_space_id`) sont posées en
--       `ON DELETE RESTRICT` (conforme `src/db/schema.ts`).
--   H5. `activities.business_space_id` conserve `ON DELETE CASCADE`
--       conformément à `src/db/schema.ts:67` (non modifié par 001/002).
--   H6. `financial_accounts.activity_id` conserve `ON DELETE SET NULL`
--       (`src/db/schema.ts:102`) ; `transactions.activity_id` conserve
--       `ON DELETE RESTRICT` (`src/db/schema.ts:225`).
--   H7. Aucun index secondaire non prouvé n'est ajouté hors PK et UNIQUE.
--   H8. Aucune politique RLS ni trigger n'est présent en pré-Phase 1.
--   H9. `uq_transactions_reversal_of_id` est VOLONTAIREMENT OMIS ici afin
--       qu'il soit créé par `drizzle/0001_uq_transactions_reversal_of_id.sql`
--       (étape 1/9).
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_pg_ver_num INTEGER;
BEGIN
  IF CURRENT_USER <> 'ai_studio_admin' THEN
    RAISE EXCEPTION 'TEST_ONLY_RECONSTRUCTED_BASELINE : rôle ai_studio_admin requis (actuel: %)', CURRENT_USER;
  END IF;
  v_pg_ver_num := pg_catalog.current_setting('server_version_num')::INTEGER;
  IF v_pg_ver_num < 180007 OR v_pg_ver_num >= 190000 THEN
    RAISE EXCEPTION 'TEST_ONLY_RECONSTRUCTED_BASELINE : PostgreSQL 18.7..18.x requis (détecté: %)', v_pg_ver_num;
  END IF;
  IF pg_catalog.current_database() !~ '^nkawari_pg18_test_[a-f0-9]{12}$' THEN
    RAISE EXCEPTION 'TEST_ONLY_RECONSTRUCTED_BASELINE : base cible non jetable refusée (%)', pg_catalog.current_database();
  END IF;
END $$;

-- 1. public.users (séquence users_id_seq)
CREATE TABLE public.users (
  id               SERIAL PRIMARY KEY,
  uid              TEXT NOT NULL,
  email            TEXT NOT NULL,
  full_name        TEXT,
  default_currency TEXT NOT NULL DEFAULT 'XOF',
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT users_uid_unique UNIQUE (uid)
);

-- 2. public.personal_spaces (séquence personal_spaces_id_seq)
CREATE TABLE public.personal_spaces (
  id               SERIAL PRIMARY KEY,
  user_id          INTEGER NOT NULL,
  label            TEXT NOT NULL DEFAULT 'Mon Espace Personnel',
  primary_currency TEXT NOT NULL DEFAULT 'XOF',
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT personal_spaces_user_id_unique UNIQUE (user_id),
  CONSTRAINT personal_spaces_user_id_users_id_fk
    FOREIGN KEY (user_id) REFERENCES public.users (id) ON DELETE RESTRICT
);

-- 3. public.business_spaces (séquence business_spaces_id_seq)
CREATE TABLE public.business_spaces (
  id               SERIAL PRIMARY KEY,
  user_id          INTEGER NOT NULL,
  name             TEXT NOT NULL,
  legal_form       TEXT NOT NULL DEFAULT 'SARL',
  ifu_number       TEXT,
  rccm_number      TEXT,
  primary_currency TEXT NOT NULL DEFAULT 'XOF',
  country_code     TEXT NOT NULL DEFAULT 'BF',
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT business_spaces_user_id_users_id_fk
    FOREIGN KEY (user_id) REFERENCES public.users (id) ON DELETE RESTRICT
);

-- 4. public.activities (séquence activities_id_seq)
CREATE TABLE public.activities (
  id                SERIAL PRIMARY KEY,
  business_space_id INTEGER NOT NULL,
  code              TEXT NOT NULL,
  name              TEXT NOT NULL,
  sector            TEXT NOT NULL,
  is_active         BOOLEAN NOT NULL DEFAULT true,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT activities_business_space_id_business_spaces_id_fk
    FOREIGN KEY (business_space_id) REFERENCES public.business_spaces (id) ON DELETE CASCADE
);

-- 5. public.financial_accounts (pré-Phase 1 : SANS colonne scope_id)
CREATE TABLE public.financial_accounts (
  id                SERIAL PRIMARY KEY,
  user_id           INTEGER NOT NULL,
  space_type        TEXT NOT NULL,
  personal_space_id INTEGER,
  business_space_id INTEGER,
  activity_id       INTEGER,
  name              TEXT NOT NULL,
  account_kind      TEXT NOT NULL,
  provider_name     TEXT,
  currency          TEXT NOT NULL DEFAULT 'XOF',
  is_archived       BOOLEAN NOT NULL DEFAULT false,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT financial_accounts_user_id_users_id_fk
    FOREIGN KEY (user_id) REFERENCES public.users (id) ON DELETE RESTRICT,
  CONSTRAINT financial_accounts_personal_space_id_personal_spaces_id_fk
    FOREIGN KEY (personal_space_id) REFERENCES public.personal_spaces (id) ON DELETE RESTRICT,
  CONSTRAINT financial_accounts_business_space_id_business_spaces_id_fk
    FOREIGN KEY (business_space_id) REFERENCES public.business_spaces (id) ON DELETE RESTRICT,
  CONSTRAINT financial_accounts_activity_id_activities_id_fk
    FOREIGN KEY (activity_id) REFERENCES public.activities (id) ON DELETE SET NULL
);

-- 6. public.transactions (pré-Phase 1 : SANS scope_id, personal_space_id, reference_code, transfer_id)
CREATE TABLE public.transactions (
  id                SERIAL PRIMARY KEY,
  user_id           INTEGER NOT NULL,
  account_id        INTEGER NOT NULL,
  space_type        TEXT NOT NULL,
  business_space_id INTEGER,
  activity_id       INTEGER,
  direction         TEXT NOT NULL,
  entry_kind        TEXT NOT NULL,
  amount            NUMERIC(18, 2) NOT NULL,
  currency          TEXT NOT NULL DEFAULT 'XOF',
  category          TEXT NOT NULL,
  label             TEXT NOT NULL,
  channel           TEXT NOT NULL DEFAULT 'MANUAL',
  status            TEXT NOT NULL DEFAULT 'VALIDATED',
  transfer_group_id UUID,
  reversal_of_id    INTEGER,
  occurred_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT transactions_user_id_users_id_fk
    FOREIGN KEY (user_id) REFERENCES public.users (id) ON DELETE RESTRICT,
  CONSTRAINT transactions_account_id_financial_accounts_id_fk
    FOREIGN KEY (account_id) REFERENCES public.financial_accounts (id) ON DELETE RESTRICT,
  CONSTRAINT transactions_business_space_id_business_spaces_id_fk
    FOREIGN KEY (business_space_id) REFERENCES public.business_spaces (id) ON DELETE RESTRICT,
  CONSTRAINT transactions_activity_id_activities_id_fk
    FOREIGN KEY (activity_id) REFERENCES public.activities (id) ON DELETE RESTRICT
);

-- Privilèges minimaux applicatifs (ZÉRO UPDATE, DELETE ni TRUNCATE sur public.transactions)
REVOKE ALL ON TABLE public.users, public.personal_spaces, public.business_spaces,
  public.activities, public.financial_accounts, public.transactions FROM PUBLIC, ai_studio_app_user;

GRANT SELECT, INSERT, UPDATE ON TABLE public.users TO ai_studio_app_user;
GRANT SELECT, INSERT, UPDATE ON TABLE public.personal_spaces TO ai_studio_app_user;
GRANT SELECT, INSERT, UPDATE ON TABLE public.business_spaces TO ai_studio_app_user;
GRANT SELECT, INSERT, UPDATE ON TABLE public.activities TO ai_studio_app_user;
GRANT SELECT, INSERT, UPDATE ON TABLE public.financial_accounts TO ai_studio_app_user;
GRANT SELECT, INSERT ON TABLE public.transactions TO ai_studio_app_user;

GRANT USAGE, SELECT ON SEQUENCE
  public.users_id_seq,
  public.personal_spaces_id_seq,
  public.business_spaces_id_seq,
  public.activities_id_seq,
  public.financial_accounts_id_seq,
  public.transactions_id_seq
TO ai_studio_app_user;

-- Sécurisation schéma public (empêche CREATE arbitraire par le rôle applicatif)
REVOKE CREATE ON SCHEMA public FROM PUBLIC, ai_studio_app_user;

COMMIT;
