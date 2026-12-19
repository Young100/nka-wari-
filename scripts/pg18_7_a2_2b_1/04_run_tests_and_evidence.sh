#!/usr/bin/env bash
# =============================================================================
# NKA WARI — A2.2b-1 / C.1 — SETUP-PLAN-05.2 (LOT E)
# FICHIER : scripts/pg18_7_a2_2b_1/04_run_tests_and_evidence.sh
# OBJET   : Preuves cluster (socket Unix local postgres), audit privilèges
#           table/colonne + ACL fn_lock_transaction_for_compensation, et
#           exécution des tests avec env -i + DOTENV_CONFIG_PATH=/dev/null +
#           SQL_HOST=127.0.0.1 + SQL_PORT=5432.
# STATUT  : PROPOSITION NON EXÉCUTÉE (syntaxe vérifiée via bash -n uniquement)
# =============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=00_lib_manifest.sh
. "${SCRIPT_DIR}/00_lib_manifest.sh"

ADMIN_PW=""
APP_PW=""
trap 'unset ADMIN_PW APP_PW || true' EXIT

die() {
  printf 'ERREUR [tests]: %s\n' "$1" >&2
  exit 1
}

[[ "$(id -u)" -eq 0 ]] || die "exécution root requise"
refuse_ambient_pg_env

readonly REPO_ROOT="/app/applet"
load_manifest_strict "/root/nkawari_pg18_campaign.manifest" 0

PG_SOCKET_DIR="$(get_manifest_value "PG_SOCKET_DIR")"
PG_PORT="$(get_manifest_value "PG_PORT")"
PG_SYSID="$(get_manifest_value "PG_SYSID")"
PROV_TAG="$(get_manifest_value "PROV_TAG")"
TEST_DB_NAME="$(get_manifest_value "TEST_DB_NAME")"
ADMIN_ROLE="$(get_manifest_value "ADMIN_ROLE")"
APP_ROLE="$(get_manifest_value "APP_ROLE")"
ADMIN_PW_FILE="$(get_manifest_value "ADMIN_PW_FILE")"
APP_PW_FILE="$(get_manifest_value "APP_PW_FILE")"

# Absence totale de fichiers .env* parasites
for env_candidate in \
  .env .env.local .env.development .env.development.local \
  .env.test .env.test.local .env.production .env.production.local; do
  if [[ -e "${REPO_ROOT}/${env_candidate}" || -L "${REPO_ROOT}/${env_candidate}" ]]; then
    die "fichier env parasite détecté: ${REPO_ROOT}/${env_candidate}"
  fi
done

[[ -f "$ADMIN_PW_FILE" && ! -L "$ADMIN_PW_FILE" ]] || die "mot de passe admin absent"
[[ -f "$APP_PW_FILE" && ! -L "$APP_PW_FILE" ]] || die "mot de passe app absent"
ADMIN_PW="$(cat "$ADMIN_PW_FILE")"
APP_PW="$(cat "$APP_PW_FILE")"

# 1. Preuve cluster sous postgres via socket Unix local
OBSERVED_SYSID="$(env -i PATH="/usr/lib/postgresql/18/bin:/usr/bin:/bin" \
  su -s /bin/bash postgres -c \
  "psql -h '${PG_SOCKET_DIR}' -p '${PG_PORT}' -U postgres -d postgres -Atc 'SELECT system_identifier::text FROM pg_catalog.pg_control_system();'")"
[[ "$OBSERVED_SYSID" == "$PG_SYSID" ]] || die "SYSID divergent ($OBSERVED_SYSID vs $PG_SYSID)"

# 2. Preuve base jetable étiquetée + audit privilèges table/colonne + ACL fonction 006
env -i PATH="/usr/lib/postgresql/18/bin:/usr/bin:/bin" \
  PGPASSWORD="$ADMIN_PW" PROV_TAG="$PROV_TAG" \
  psql -h 127.0.0.1 -p "$PG_PORT" -U "$ADMIN_ROLE" -d "$TEST_DB_NAME" \
  -v ON_ERROR_STOP=1 << 'EOF_AUDIT'
\getenv prov_tag PROV_TAG
SELECT pg_catalog.set_config('nkawari.exp_tag', :'prov_tag', false) \g /dev/null

SELECT
  has_table_privilege('ai_studio_app_user', 'public.transactions', 'SELECT')   AS tx_select,
  has_table_privilege('ai_studio_app_user', 'public.transactions', 'INSERT')   AS tx_insert,
  has_table_privilege('ai_studio_app_user', 'public.transactions', 'UPDATE')   AS tx_update,
  has_table_privilege('ai_studio_app_user', 'public.transactions', 'DELETE')   AS tx_delete,
  has_table_privilege('ai_studio_app_user', 'public.transactions', 'TRUNCATE') AS tx_truncate,
  has_any_column_privilege('ai_studio_app_user', 'public.transactions', 'UPDATE') AS tx_any_col_update;

DO $$
DECLARE
  v_tag TEXT := pg_catalog.shobj_description(
    (SELECT oid FROM pg_catalog.pg_database WHERE datname = pg_catalog.current_database()),
    'pg_database'
  );
BEGIN
  IF v_tag IS DISTINCT FROM pg_catalog.current_setting('nkawari.exp_tag', false) THEN
    RAISE EXCEPTION 'Audit provenance : étiquette base divergente';
  END IF;
  IF pg_catalog.has_table_privilege('ai_studio_app_user', 'public.transactions', 'UPDATE')
     OR pg_catalog.has_any_column_privilege('ai_studio_app_user', 'public.transactions', 'UPDATE')
     OR pg_catalog.has_table_privilege('ai_studio_app_user', 'public.transactions', 'DELETE')
     OR pg_catalog.has_table_privilege('ai_studio_app_user', 'public.transactions', 'TRUNCATE')
     OR pg_catalog.has_table_privilege('ai_studio_app_user', 'public.transactions', 'REFERENCES')
     OR pg_catalog.has_table_privilege('ai_studio_app_user', 'public.transactions', 'TRIGGER') THEN
    RAISE EXCEPTION 'Audit privilèges : ai_studio_app_user détient un privilège interdit sur public.transactions';
  END IF;
  IF NOT pg_catalog.has_function_privilege(
    'ai_studio_app_user',
    'public.fn_lock_transaction_for_compensation(integer, integer)',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'Audit fonction 006 : EXECUTE absent pour ai_studio_app_user';
  END IF;
  IF pg_catalog.has_function_privilege(
    'public',
    'public.fn_lock_transaction_for_compensation(integer, integer)',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'Audit fonction 006 : EXECUTE accordé à PUBLIC';
  END IF;
END $$;
EOF_AUDIT

# 3. Exécution isolée des tests (dotenv neutralisé via DOTENV_CONFIG_PATH=/dev/null,
#    aucune variable PG* transmise, hôte et port explicitement forcés à 127.0.0.1:5432)
cd "$REPO_ROOT"
env -i \
  PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" \
  HOME="/root" \
  NODE_ENV="test" \
  DOTENV_CONFIG_PATH="/dev/null" \
  SQL_HOST="127.0.0.1" \
  SQL_PORT="5432" \
  SQL_DB_NAME="$TEST_DB_NAME" \
  SQL_MAINTENANCE_DB="postgres" \
  SQL_USER="$APP_ROLE" \
  SQL_PASSWORD="$APP_PW" \
  SQL_ADMIN_USER="$ADMIN_ROLE" \
  SQL_ADMIN_PASSWORD="$ADMIN_PW" \
  NKAWARI_DISPOSABLE_TEST_DB_DROP="0" \
  npx tsx --test \
    src/server/modules/ledger/__tests__/disposable-test-db.test.ts \
    src/db/__tests__/db-foundation.test.ts \
    src/server/modules/ledger/__tests__/lot-a-b.offline.test.ts \
    src/server/modules/ledger/__tests__/ledger.security.test.ts
