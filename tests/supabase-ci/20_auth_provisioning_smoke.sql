-- CI ONLY. Runs after the core DDL, financial RPC smoke tests and the
-- Auth provisioning draft on an ephemeral PostgreSQL 18 service.
\set ON_ERROR_STOP on

-- Backfill is idempotent and reuses spaces that predate the provisioning trigger.
do $backfill_validation$
declare v_user_id uuid; v_count integer;
begin
  for v_user_id in
    select id from auth.users
    where id between '10000000-0000-4000-8000-000000000001'::uuid
                 and '10000000-0000-4000-8000-000000000007'::uuid
  loop
    select count(*) into v_count from public.profiles where id = v_user_id;
    if v_count <> 1 then raise exception 'Backfill profile count invalid for %.', v_user_id; end if;
    select count(*) into v_count from public.personal_spaces where owner_user_id = v_user_id;
    if v_count <> 1 then raise exception 'Backfill personal-space count invalid for %.', v_user_id; end if;
    select count(*) into v_count
    from public.financial_accounts fa
    join public.personal_spaces ps on ps.id = fa.personal_space_id
    where fa.owner_user_id = v_user_id and ps.owner_user_id = v_user_id
      and fa.is_system_default = true and fa.account_kind = 'CASH'
      and fa.currency = 'XOF';
    if v_count <> 1 then raise exception 'Backfill default-cash count invalid for %.', v_user_id; end if;
  end loop;
end
$backfill_validation$;

insert into auth.users (id, email, raw_user_meta_data)
values ('90000000-0000-4000-8000-000000000001',
        'signup@nka-wari.invalid', '{"full_name":"Provisioning Test"}'::jsonb);

do $signup_validation$
declare v_count integer; v_space_id uuid;
begin
  select count(*) into v_count from public.profiles
  where id = '90000000-0000-4000-8000-000000000001'
    and email = 'signup@nka-wari.invalid' and full_name = 'Provisioning Test';
  if v_count <> 1 then raise exception 'Auth trigger did not create the expected profile.'; end if;

  select count(*) into v_count
  from public.personal_spaces
  where owner_user_id = '90000000-0000-4000-8000-000000000001';
  select id into v_space_id from public.personal_spaces
  where owner_user_id = '90000000-0000-4000-8000-000000000001';
  if v_count <> 1 then raise exception 'Auth trigger did not create exactly one personal space.'; end if;

  select count(*) into v_count from public.financial_accounts
  where owner_user_id = '90000000-0000-4000-8000-000000000001'
    and personal_space_id = v_space_id and is_system_default = true
    and account_kind = 'CASH' and currency = 'XOF';
  if v_count <> 1 then raise exception 'Auth trigger did not create exactly one default XOF cash account.'; end if;

  select count(*) into v_count from public.transactions
  where owner_user_id = '90000000-0000-4000-8000-000000000001';
  if v_count <> 0 then raise exception 'Provisioning must not fabricate an opening-balance transaction.'; end if;

  select count(*) into v_count from public.business_spaces
  where owner_user_id = '90000000-0000-4000-8000-000000000001';
  if v_count <> 0 then raise exception 'Professional spaces must not be created during signup.'; end if;
end
$signup_validation$;

-- A retry cannot duplicate records or overwrite profile data from metadata.
select public.provision_personal_space_for_auth_user(
  '90000000-0000-4000-8000-000000000001',
  'attacker-controlled@nka-wari.invalid',
  '{"full_name":"Overwritten Name","role":"ADMIN"}'::jsonb
);

do $idempotency_validation$
declare v_count integer;
begin
  select count(*) into v_count from public.profiles
  where id = '90000000-0000-4000-8000-000000000001'
    and email = 'signup@nka-wari.invalid' and full_name = 'Provisioning Test';
  if v_count <> 1 then raise exception 'Idempotent retry overwrote profile attributes.'; end if;
  select count(*) into v_count from public.personal_spaces
  where owner_user_id = '90000000-0000-4000-8000-000000000001';
  if v_count <> 1 then raise exception 'Idempotent retry duplicated personal space.'; end if;
  select count(*) into v_count from public.financial_accounts
  where owner_user_id = '90000000-0000-4000-8000-000000000001'
    and is_system_default = true and account_kind = 'CASH';
  if v_count <> 1 then raise exception 'Idempotent retry duplicated default cash account.'; end if;
  if has_function_privilege('authenticated',
       'public.provision_personal_space_for_auth_user(uuid,text,jsonb)', 'EXECUTE')
     or has_function_privilege('anon',
       'public.provision_personal_space_for_auth_user(uuid,text,jsonb)', 'EXECUTE') then
    raise exception 'Provisioning helper is executable by client roles.';
  end if;
  if has_function_privilege('authenticated',
       'public.handle_new_auth_user_provisioning()', 'EXECUTE')
     or has_function_privilege('anon',
       'public.handle_new_auth_user_provisioning()', 'EXECUTE') then
    raise exception 'Auth trigger function is executable by client roles.';
  end if;

  if exists (
    select 1
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prosecdef
      and p.proname in (
        'provision_personal_space_for_auth_user',
        'handle_new_auth_user_provisioning'
      )
      and coalesce(array_to_string(p.proconfig, ','), '') not like '%search_path=pg_catalog, pg_temp%'
  ) then
    raise exception 'An Auth SECURITY DEFINER function does not pin search_path to pg_catalog.';
  end if;
end
$idempotency_validation$;

-- An archived legacy cash account must not become the system default.
insert into auth.users (id, email, raw_user_meta_data)
values ('90000000-0000-4000-8000-000000000002',
        'archived-cash@nka-wari.invalid', '{}'::jsonb);

update public.financial_accounts
set is_archived = true, is_system_default = false
where owner_user_id = '90000000-0000-4000-8000-000000000002'
  and is_system_default = true;

select public.provision_personal_space_for_auth_user(
  '90000000-0000-4000-8000-000000000002',
  'archived-cash@nka-wari.invalid', '{}'::jsonb
);

do $archived_account_validation$
declare v_count integer;
begin
  select count(*) into v_count from public.financial_accounts
  where owner_user_id = '90000000-0000-4000-8000-000000000002'
    and is_system_default = true and is_archived = false
    and account_kind = 'CASH' and currency = 'XOF';
  if v_count <> 1 then
    raise exception 'Provisioning did not create one active default cash account when only archived cash existed.';
  end if;
  select count(*) into v_count from public.financial_accounts
  where owner_user_id = '90000000-0000-4000-8000-000000000002'
    and is_system_default = true and is_archived = true;
  if v_count <> 0 then raise exception 'An archived account was adopted as the system default.'; end if;
end
$archived_account_validation$;

-- Inject a provisioning failure and prove that the Auth insert and all
-- provisioning rows are rolled back as one transaction.
create or replace function public.ci_fail_auth_provisioning_account()
returns trigger language plpgsql as $$
begin
  if new.owner_user_id = '90000000-0000-4000-8000-000000000099'::uuid
     and new.is_system_default = true then
    raise exception 'CI_INJECTED_PROVISIONING_FAILURE';
  end if;
  return new;
end;
$$;
create trigger ci_fail_auth_provisioning_account
before insert on public.financial_accounts
for each row execute function public.ci_fail_auth_provisioning_account();

do $atomicity_validation$
declare v_message text; v_count integer;
begin
  begin
    insert into auth.users (id, email, raw_user_meta_data)
    values ('90000000-0000-4000-8000-000000000099',
            'rollback@nka-wari.invalid', '{"name":"Must Roll Back"}'::jsonb);
  exception when others then
    get stacked diagnostics v_message = message_text;
    if v_message <> 'CI_INJECTED_PROVISIONING_FAILURE' then raise; end if;
  end;
  select count(*) into v_count from auth.users
  where id = '90000000-0000-4000-8000-000000000099';
  if v_count <> 0 then raise exception 'Failed signup left auth.users row behind.'; end if;
  select count(*) into v_count from public.profiles
  where id = '90000000-0000-4000-8000-000000000099';
  if v_count <> 0 then raise exception 'Failed signup left profile row behind.'; end if;
  select count(*) into v_count from public.personal_spaces
  where owner_user_id = '90000000-0000-4000-8000-000000000099';
  if v_count <> 0 then raise exception 'Failed signup left personal space behind.'; end if;
end
$atomicity_validation$;

drop trigger ci_fail_auth_provisioning_account on public.financial_accounts;
drop function public.ci_fail_auth_provisioning_account();

select 'Supabase Auth provisioning, backfill, idempotency and rollback tests passed' as result;
