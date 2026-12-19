-- CI ONLY: runs against the synthetic live-schema identity fixture.
\set ON_ERROR_STOP on

-- The two pre-existing synthetic test identities must not be backfilled.
do $no_backfill$
declare v_count integer;
begin
  select count(*) into v_count from public.user_profiles
  where id in (
    '10000000-0000-4000-8000-000000000001',
    '10000000-0000-4000-8000-000000000002'
  );
  if v_count <> 0 then raise exception 'Existing synthetic test profiles were provisioned unexpectedly.'; end if;

  select count(*) into v_count from public.workspaces
  where owner_user_id in (
    '10000000-0000-4000-8000-000000000001',
    '10000000-0000-4000-8000-000000000002'
  );
  if v_count <> 0 then raise exception 'Existing synthetic test identities received workspaces unexpectedly.'; end if;
end
$no_backfill$;

-- New signup: only display metadata is consumed; role/admin claims are ignored.
insert into auth.users (id,email,raw_user_meta_data)
values (
  '90000000-0000-4000-8000-000000000001',
  'new-user@example.invalid',
  '{"display_name":"  Nka Wari Test  ","role":"admin","is_admin":true}'::jsonb
);

do $signup$
declare v_count integer; v_workspace_id uuid;
begin
  select count(*) into v_count from public.user_profiles
  where id = '90000000-0000-4000-8000-000000000001'
    and display_name = 'Nka Wari Test'
    and locale = 'fr'
    and timezone = 'Africa/Ouagadougou';
  if v_count <> 1 then raise exception 'Profile provisioning failed or metadata was not normalized.'; end if;

  select count(*) into v_count
  from public.workspaces
  where owner_user_id = '90000000-0000-4000-8000-000000000001'
    and type = 'personal'
    and name = 'Mon espace personnel'
    and status = 'active';
  select id into v_workspace_id
  from public.workspaces
  where owner_user_id = '90000000-0000-4000-8000-000000000001'
    and type = 'personal';
  if v_count <> 1 then raise exception 'Exactly one personal workspace was not created.'; end if;

  select count(*) into v_count from public.workspace_members
  where workspace_id = v_workspace_id
    and user_id = '90000000-0000-4000-8000-000000000001'
    and role = 'owner'
    and status = 'active';
  if v_count <> 1 then raise exception 'Owner membership was not provisioned exactly once.'; end if;

  select count(*) into v_count from public.workspaces
  where owner_user_id = '90000000-0000-4000-8000-000000000001'
    and type = 'business';
  if v_count <> 0 then raise exception 'Signup unexpectedly created a business workspace.'; end if;
end
$signup$;

-- Internal retry: idempotent, does not overwrite the existing profile name.
select app_private.provision_auth_user(
  '90000000-0000-4000-8000-000000000001',
  '{"display_name":"Different Name","role":"owner"}'::jsonb
);

do $idempotency$
declare v_count integer;
begin
  select count(*) into v_count from public.user_profiles
  where id = '90000000-0000-4000-8000-000000000001'
    and display_name = 'Nka Wari Test';
  if v_count <> 1 then raise exception 'Retry overwrote profile data.'; end if;

  select count(*) into v_count from public.workspaces
  where owner_user_id = '90000000-0000-4000-8000-000000000001'
    and type = 'personal';
  if v_count <> 1 then raise exception 'Retry duplicated personal workspace.'; end if;

  select count(*) into v_count from public.workspace_members
  where user_id = '90000000-0000-4000-8000-000000000001'
    and role = 'owner';
  if v_count <> 1 then raise exception 'Retry duplicated owner membership.'; end if;
end
$idempotency$;

-- A long display name is safely truncated to the live column's 120-char limit.
insert into auth.users (id,email,raw_user_meta_data)
values (
  '90000000-0000-4000-8000-000000000002',
  'long-name@example.invalid',
  jsonb_build_object('full_name', repeat('A', 200))
);

do $length$
declare v_len integer;
begin
  select char_length(display_name) into v_len from public.user_profiles
  where id = '90000000-0000-4000-8000-000000000002';
  if v_len <> 120 then raise exception 'Display name was not bounded to 120 characters.'; end if;
end
$length$;

-- Provisioning functions must not be callable by client roles.
do $privileges$
begin
  if has_function_privilege('anon','app_private.provision_auth_user(uuid,jsonb)','EXECUTE')
     or has_function_privilege('authenticated','app_private.provision_auth_user(uuid,jsonb)','EXECUTE') then
    raise exception 'Provisioning helper is executable by a client role.';
  end if;

  if has_function_privilege('anon','app_private.handle_new_auth_user()','EXECUTE')
     or has_function_privilege('authenticated','app_private.handle_new_auth_user()','EXECUTE') then
    raise exception 'Auth trigger function is executable by a client role.';
  end if;

  if not exists (
    select 1 from pg_catalog.pg_proc p
    where p.oid = 'app_private.provision_auth_user(uuid,jsonb)'::regprocedure
      and p.prosecdef
      and p.proconfig @> array['search_path=""']
  ) then
    raise exception 'Provisioning helper must be SECURITY DEFINER with an empty search_path.';
  end if;

  if not exists (
    select 1 from pg_catalog.pg_proc p
    where p.oid = 'app_private.handle_new_auth_user()'::regprocedure
      and p.prosecdef
      and p.proconfig @> array['search_path=""']
  ) then
    raise exception 'Auth trigger function must be SECURITY DEFINER with an empty search_path.';
  end if;
end
$privileges$;

-- RLS still isolates profiles when a client session is used.
set request.jwt.claim.sub = '90000000-0000-4000-8000-000000000001';
set role authenticated;
do $rls$
declare v_count integer;
begin
  select count(*) into v_count from public.user_profiles;
  if v_count <> 1 then raise exception 'Profile SELECT policy did not isolate the current user.'; end if;
end
$rls$;
reset role;
reset request.jwt.claim.sub;

-- Inject a membership failure. The Auth insert, profile, workspace and
-- membership must all roll back atomically.
create or replace function app_private.ci_reject_owner_membership()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  if new.user_id = '90000000-0000-4000-8000-000000000099'::uuid then
    raise exception 'CI_INJECTED_OWNER_MEMBERSHIP_FAILURE';
  end if;
  return new;
end;
$function$;

create trigger ci_reject_owner_membership
before insert on public.workspace_members
for each row execute function app_private.ci_reject_owner_membership();

do $atomicity$
declare v_message text; v_count integer;
begin
  begin
    insert into auth.users (id,email,raw_user_meta_data)
    values (
      '90000000-0000-4000-8000-000000000099',
      'rollback@example.invalid',
      '{"name":"Must Roll Back"}'::jsonb
    );
  exception when others then
    get stacked diagnostics v_message = message_text;
    if v_message <> 'CI_INJECTED_OWNER_MEMBERSHIP_FAILURE' then raise; end if;
  end;

  select count(*) into v_count from auth.users
  where id = '90000000-0000-4000-8000-000000000099';
  if v_count <> 0 then raise exception 'Failed signup left auth.users row behind.'; end if;

  select count(*) into v_count from public.user_profiles
  where id = '90000000-0000-4000-8000-000000000099';
  if v_count <> 0 then raise exception 'Failed signup left profile behind.'; end if;

  select count(*) into v_count from public.workspaces
  where owner_user_id = '90000000-0000-4000-8000-000000000099';
  if v_count <> 0 then raise exception 'Failed signup left workspace behind.'; end if;
end
$atomicity$;

drop trigger ci_reject_owner_membership on public.workspace_members;
drop function app_private.ci_reject_owner_membership();

select 'Live-schema Auth provisioning draft tests passed' as result;
