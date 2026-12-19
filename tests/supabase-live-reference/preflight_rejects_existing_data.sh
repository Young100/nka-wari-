#!/usr/bin/env bash
set -euo pipefail

database="nka_wari_reference_nonempty_ci"
createdb "$database"
export PGDATABASE="$database"

psql --no-psqlrc --set ON_ERROR_STOP=1 \
  --file tests/supabase-live-reference/00_reference_fixture.sql

psql --no-psqlrc --set ON_ERROR_STOP=1 --command "
  insert into public.business_activities(workspace_id,name)
  values ('20000000-0000-4000-8000-000000000001','Existing activity');
"

if psql --no-psqlrc --set ON_ERROR_STOP=1 \
  --file docs/architecture/live-supabase-reference-foundation-v1-draft.sql; then
  echo "ERROR: migration unexpectedly accepted a populated business table" >&2
  exit 1
fi

code_column="$(psql --no-psqlrc -At --command "
  select exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='business_activities' and column_name='code'
  );
")"
counter_table="$(psql --no-psqlrc -At --command "
  select pg_catalog.to_regclass('app_private.document_counters') is not null;
")"

if [[ "$code_column" != "f" || "$counter_table" != "f" ]]; then
  echo "ERROR: failed preflight left partial schema changes" >&2
  exit 1
fi

echo "PASS: populated business tables are rejected and migration rolls back cleanly"
