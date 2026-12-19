-- CI ONLY: verify a clean replay of the 31 deployed Supabase migrations.
-- This runs only against the ephemeral Supabase local stack in GitHub Actions.

\set ON_ERROR_STOP on

do $verify_live_replay$
declare
  actual_tables text[];
  expected_tables text[] := array[
    'activity_members',
    'business_activities',
    'financial_accounts',
    'financial_overdraft_settings',
    'interspace_transfers',
    'permission_audit_logs',
    'transaction_entries',
    'transactions',
    'user_profiles',
    'workspace_members',
    'workspaces'
  ];
  actual_views text[];
  expected_views text[] := array['account_available_balances','account_balances'];
  migration_count integer;
  rls_count integer;
  policy_count integer;
  trigger_count integer;
  private_function_count integer;
  private_definer_count integer;
  empty_financial_tables boolean;
begin
  select array_agg(c.relname order by c.relname)
    into actual_tables
  from pg_catalog.pg_class c
  join pg_catalog.pg_namespace n on n.oid=c.relnamespace
  where n.nspname='public' and c.relkind in ('r','p');

  if actual_tables is distinct from expected_tables then
    raise exception 'Public table set mismatch. Expected %, got %',expected_tables,actual_tables;
  end if;

  select array_agg(c.relname order by c.relname)
    into actual_views
  from pg_catalog.pg_class c
  join pg_catalog.pg_namespace n on n.oid=c.relnamespace
  where n.nspname='public' and c.relkind='v'
    and c.relname in ('account_balances','account_available_balances');

  if actual_views is distinct from expected_views then
    raise exception 'Balance view set mismatch. Expected %, got %',expected_views,actual_views;
  end if;

  select count(*) into rls_count
  from pg_catalog.pg_class c
  join pg_catalog.pg_namespace n on n.oid=c.relnamespace
  where n.nspname='public' and c.relkind in ('r','p') and c.relrowsecurity;

  if rls_count <> 11 then
    raise exception 'Expected RLS enabled on 11 public tables; got %',rls_count;
  end if;

  select count(*) into policy_count
  from pg_catalog.pg_policies
  where schemaname='public';

  if policy_count <> 21 then
    raise exception 'Expected 21 public RLS policies; got %',policy_count;
  end if;

  select count(*) into trigger_count
  from pg_catalog.pg_trigger t
  join pg_catalog.pg_class c on c.oid=t.tgrelid
  join pg_catalog.pg_namespace n on n.oid=c.relnamespace
  where n.nspname='public' and not t.tgisinternal;

  if trigger_count <> 13 then
    raise exception 'Expected 13 application triggers on public tables; got %',trigger_count;
  end if;

  select count(*) into private_function_count
  from pg_catalog.pg_proc p
  join pg_catalog.pg_namespace n on n.oid=p.pronamespace
  where n.nspname='app_private';

  if private_function_count <> 24 then
    raise exception 'Expected 24 app_private functions; got %',private_function_count;
  end if;

  select count(*) into private_definer_count
  from pg_catalog.pg_proc p
  join pg_catalog.pg_namespace n on n.oid=p.pronamespace
  where n.nspname='app_private' and p.prosecdef;

  if private_definer_count <> 22 then
    raise exception 'Expected 22 SECURITY DEFINER app_private functions; got %',private_definer_count;
  end if;

  if to_regnamespace('app_private') is null
     or not has_schema_privilege('postgres','app_private','USAGE')
     or not has_schema_privilege('postgres','app_private','CREATE')
     or not has_schema_privilege('authenticated','app_private','USAGE')
     or has_schema_privilege('authenticated','app_private','CREATE')
     or has_schema_privilege('anon','app_private','USAGE')
     or has_schema_privilege('service_role','app_private','USAGE') then
    raise exception 'app_private schema owner/ACL baseline does not match deployed project';
  end if;

  if to_regnamespace('cron') is null or not exists (
    select 1 from pg_catalog.pg_extension where extname='pg_cron'
  ) then
    raise exception 'pg_cron extension/schema is missing from the local replay';
  end if;

  if to_regclass('auth.users') is null or to_regprocedure('auth.uid()') is null then
    raise exception 'Supabase Auth schema is not available in the local stack';
  end if;

  select count(*) into migration_count
  from supabase_migrations.schema_migrations;

  if migration_count <> 31 then
    raise exception 'Expected 31 applied project migrations; got %',migration_count;
  end if;

  select
    (not exists(select 1 from public.financial_accounts))
    and (not exists(select 1 from public.transactions))
    and (not exists(select 1 from public.transaction_entries))
    and (not exists(select 1 from public.interspace_transfers))
    and (not exists(select 1 from public.financial_overdraft_settings))
    into empty_financial_tables;

  if not empty_financial_tables then
    raise exception 'Clean replay unexpectedly contains financial rows';
  end if;

  raise notice 'Live migration replay verified: 31 migrations, 11 RLS tables, 21 policies, 13 triggers, 2 balance views, 24 private functions, 22 SECURITY DEFINER functions, pg_cron and Supabase Auth.';
end
$verify_live_replay$;
