#!/usr/bin/env bash
set -Eeuo pipefail

# Rebuild a disposable schema from the private 2026-12-23 dump, replay the
# repository SQL deltas missing from the 2026-12-23 snapshot, then apply the expense candidate migration.
# No hard-coded project, no database drop/reset, and no production endpoint.
#
# Required:
#   DATABASE_URL=postgresql://...  # NEW, EMPTY disposable local database
#   SCHEMA_DUMP=/path/to/nka-wari-schema.sql
#
# Run from repository root:
#   DATABASE_URL=... SCHEMA_DUMP=... bash scripts/validate-expense-migration-local.sh

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
: "${DATABASE_URL:?Set DATABASE_URL to a NEW, EMPTY disposable local database}"
: "${SCHEMA_DUMP:?Set SCHEMA_DUMP to the private schema-only dump path}"

for command in psql awk sed sha256sum; do
  command -v "$command" >/dev/null 2>&1 || { echo "Missing required command: $command" >&2; exit 2; }
done
[[ -f "$SCHEMA_DUMP" ]] || { echo "Schema dump not found: $SCHEMA_DUMP" >&2; exit 2; }

EXPECTED_SHA="4380d5a3049613f632caae44b16c0308c94e83f09a0247b403b4f20cd27db616"
ACTUAL_SHA="$(sha256sum "$SCHEMA_DUMP" | awk '{print $1}')"
[[ "$ACTUAL_SHA" == "$EXPECTED_SHA" ]] || {
  echo "Dump SHA-256 mismatch; refusing to continue." >&2
  echo "Expected: $EXPECTED_SHA" >&2
  echo "Actual:   $ACTUAL_SHA" >&2
  exit 3
}

PSQL=(psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1)

# Defense in depth: only the explicitly named disposable database on a
# loopback/local-socket PostgreSQL server is accepted. This prevents an
# accidental DATABASE_URL from ever applying DDL to a hosted project.
TARGET_DB="$("${PSQL[@]}" -Atc "SELECT current_database()")"
if [[ "$TARGET_DB" != "nka_wari_expense_validation_v2" ]]; then
  echo "Refusing database '$TARGET_DB'. Create and use exactly: nka_wari_expense_validation_v2" >&2
  exit 4
fi
SERVER_ADDR="$("${PSQL[@]}" -Atc "SELECT coalesce(host(inet_server_addr()), 'local-socket')")"
case "$SERVER_ADDR" in
  127.0.0.1|::1|local-socket) ;;
  *)
    echo "Refusing non-local PostgreSQL server address: $SERVER_ADDR" >&2
    echo "Use a local PostgreSQL instance only. Nothing was changed." >&2
    exit 4
    ;;
esac

SERVER_VERSION="$("${PSQL[@]}" -Atc "SHOW server_version_num")"
echo "Target database=$TARGET_DB server=$SERVER_ADDR PostgreSQL server_version_num=$SERVER_VERSION"

# Refuse non-empty public/app_private schemas. Never drop or reset anything.
EXISTING="$("${PSQL[@]}" -Atc "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('public','app_private') AND c.relkind IN ('r','p','v','m','S','f')")"
if [[ "$EXISTING" != "0" ]]; then
  echo "Target database is not empty (public/app_private objects: $EXISTING)." >&2
  echo "Use a newly created disposable database. Nothing was changed." >&2
  exit 4
fi

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT
RESTORE_SQL="$TMP_DIR/schema.sql"

# The hosted dump contains 155 pg_attver metadata statements. Keep the
# original untouched; strip only these compatibility statements for local
# PostgreSQL builds that do not recognize this PG 17.12 backport option.
sed -E '/ALTER TABLE ONLY .* ALTER COLUMN .* SET \(pg_attver=[0-9]+\);/d; /^CREATE SCHEMA public;$/d' "$SCHEMA_DUMP" > "$RESTORE_SQL"

echo "Preparing local Auth dependencies and Supabase roles..."
"${PSQL[@]}" <<'SQL'
SELECT format('CREATE ROLE %I NOLOGIN', role_name)
FROM (VALUES ('anon'), ('authenticated')) AS r(role_name)
WHERE NOT EXISTS (SELECT 1 FROM pg_roles p WHERE p.rolname=r.role_name)
\gexec
SELECT format('CREATE ROLE %I NOLOGIN BYPASSRLS', role_name)
FROM (VALUES ('service_role'), ('supabase_admin')) AS r(role_name)
WHERE NOT EXISTS (SELECT 1 FROM pg_roles p WHERE p.rolname=r.role_name)
\gexec
CREATE SCHEMA auth;
CREATE TABLE auth.users (
  id uuid PRIMARY KEY,
  aud text,
  role text,
  email text,
  created_at timestamptz DEFAULT now()
);
CREATE FUNCTION auth.uid()
RETURNS uuid
LANGUAGE sql STABLE
AS $uid$
  SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid
$uid$;
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated, service_role;
SQL

echo "Restoring verified schema snapshot..."
"${PSQL[@]}" -f "$RESTORE_SQL"

for migration in \
  drizzle/0002_create_personal_workspace_rpc.sql \
  drizzle/0003_create_financial_account_rpc.sql \
  drizzle/0004_create_and_validate_transaction_rpc.sql \
  drizzle/0005_create_internal_transfer_rpc.sql \
  drizzle/0006_internal_transfer_idempotent_replay.sql \
  drizzle/0007_transfer_receipt_reference_codes.sql \
  supabase/forward-migrations/20261229_business_expense_lifecycle.sql
do
  [[ -f "$ROOT/$migration" ]] || { echo "Missing migration source: $migration" >&2; exit 5; }
  echo "Applying $migration"
  "${PSQL[@]}" -f "$ROOT/$migration"
done

echo "Checking reconstructed expense schema..."
"${PSQL[@]}" <<'SQL'
DO $check$
DECLARE
  missing text[];
BEGIN
  SELECT array_agg(expected.name)
    INTO missing
  FROM (VALUES
    ('business_suppliers'),
    ('business_expenses'),
    ('business_expense_payments')
  ) AS expected(name)
  WHERE to_regclass('public.' || expected.name) IS NULL;

  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'Missing expected expense tables: %', missing;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='transactions' AND column_name='category'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='transactions' AND column_name='channel'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='transactions' AND column_name='attachment_reference'
  ) THEN
    RAISE EXCEPTION 'Historical transaction metadata columns from drizzle/0004 are missing';
  END IF;

  IF to_regprocedure('public.create_financial_account(uuid,text,uuid,text,text,text,text,numeric)') IS NULL
     OR to_regprocedure('public.create_and_validate_transaction(uuid,numeric,text,text,text,text,timestamptz,text,text)') IS NULL THEN
    RAISE EXCEPTION 'Historical account/transaction RPCs from drizzle/0003-0004 are missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname='create_business_expense'
  ) THEN
    RAISE EXCEPTION 'create_business_expense RPC is missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname='pay_business_expense'
  ) THEN
    RAISE EXCEPTION 'pay_business_expense RPC is missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname='cancel_business_expense'
  ) THEN
    RAISE EXCEPTION 'cancel_business_expense RPC is missing';
  END IF;
END
$check$;

SELECT n.nspname AS schema_name, c.relname AS object_name, c.relkind
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='public' AND c.relname LIKE 'business_expense%'
ORDER BY c.relname;

SELECT p.proname, pg_get_function_identity_arguments(p.oid) AS arguments,
       p.prosecdef AS security_definer, p.proconfig
FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
WHERE n.nspname='public' AND p.proname LIKE '%business_expense%'
ORDER BY p.proname;
SQL

echo "Schema reconstruction and expense migration completed."

LIVE_SCHEMA_TESTS="$ROOT/tests/supabase-expense-lifecycle/reconstructed-schema-assertions.sql"
[[ -f "$LIVE_SCHEMA_TESTS" ]] || { echo "Missing reconstructed-schema tests: $LIVE_SCHEMA_TESTS" >&2; exit 5; }
echo "Running synthetic expense lifecycle tests against the reconstructed hosted schema..."
"${PSQL[@]}" -f "$LIVE_SCHEMA_TESTS"

echo "Reconstructed hosted-schema expense lifecycle tests completed."
echo "All synthetic rows are rolled back; the hosted project is never contacted or modified."
