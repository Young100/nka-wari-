-- Nka Wari — Auth provisioning for the deployed Supabase schema
-- STATUS: REVIEW DRAFT ONLY. DO NOT APPLY TO ANY DATABASE.
--
-- Target schema inspected on 2026-12-19:
--   public.user_profiles(id, display_name, avatar_path, locale, timezone, ...)
--   public.workspaces(id, type, owner_user_id, name, status, ...)
--   public.workspace_members(workspace_id, user_id, role, status, ...)
--
-- The existing AFTER INSERT trigger on public.workspaces already creates the
-- owner membership. This draft also performs an ON CONFLICT DO NOTHING
-- membership insert as a self-healing invariant check.
--
-- This migration intentionally:
--   * creates no professional workspace;
--   * creates no financial account, opening balance, transaction or ledger row;
--   * performs NO backfill of auth.users;
--   * never reads user_metadata for role, ownership or permissions;
--   * creates no direct client-callable RPC.
--
-- Apply only after review, on a dedicated non-production Supabase project
-- whose schema has been reconstructed from the actual 31 live migrations.

begin;

-- Private helper called only by the Auth trigger. The Auth UUID is supplied by
-- auth.users; metadata is used for a display label only.
create or replace function app_private.provision_auth_user(
  p_user_id uuid,
  p_user_metadata jsonb
) returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_display_name text;
  v_workspace_id uuid;
begin
  if p_user_id is null then
    raise exception 'Auth user ID is required.'
      using errcode = '22004';
  end if;

  -- Metadata is user-editable. It is never trusted for authorization,
  -- ownership, role, workspace type, or permissions.
  v_display_name := coalesce(
    nullif(pg_catalog.btrim(p_user_metadata ->> 'display_name'), ''),
    nullif(pg_catalog.btrim(p_user_metadata ->> 'full_name'), ''),
    nullif(pg_catalog.btrim(p_user_metadata ->> 'name'), '')
  );
  if v_display_name is not null then
    v_display_name := pg_catalog.left(v_display_name, 120);
  end if;

  -- The live profile table has no email column. Email remains in auth.users.
  insert into public.user_profiles (id, display_name)
  values (p_user_id, v_display_name)
  on conflict (id) do nothing;

  -- The live schema permits only one personal workspace per owner through a
  -- partial unique index. Do not create a business workspace during signup.
  insert into public.workspaces (type, owner_user_id, name)
  values ('personal', p_user_id, 'Mon espace personnel')
  on conflict (owner_user_id) where (type = 'personal')
  do nothing;

  select w.id
    into v_workspace_id
  from public.workspaces w
  where w.owner_user_id = p_user_id
    and w.type = 'personal'
  for update;

  if v_workspace_id is null then
    raise exception 'Personal workspace provisioning failed for Auth user %.', p_user_id
      using errcode = '23503';
  end if;

  -- workspaces_add_owner_membership already inserts this row on new workspace
  -- creation. This idempotent insert also repairs a missing owner membership
  -- if the helper is intentionally retried for an existing workspace.
  insert into public.workspace_members (workspace_id, user_id, role, status)
  values (v_workspace_id, p_user_id, 'owner', 'active')
  on conflict (workspace_id, user_id) do nothing;
end;
$function$;

revoke all on function app_private.provision_auth_user(uuid, jsonb)
  from public, anon, authenticated;

-- Trigger entry point: no client-supplied UUID or RPC arguments are accepted.
create or replace function app_private.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  perform app_private.provision_auth_user(
    new.id,
    new.raw_user_meta_data
  );
  return new;
end;
$function$;

revoke all on function app_private.handle_new_auth_user()
  from public, anon, authenticated;

-- Avoid replacing or dropping an unrelated existing trigger. If this trigger
-- name already exists but points elsewhere, fail closed and require review.
do $trigger$
declare
  v_existing_function oid;
  v_expected_function oid := 'app_private.handle_new_auth_user()'::regprocedure;
begin
  select t.tgfoid
    into v_existing_function
  from pg_catalog.pg_trigger t
  where t.tgrelid = 'auth.users'::regclass
    and t.tgname = 'nka_wari_auth_user_provisioning'
    and not t.tgisinternal;

  if v_existing_function is null then
    execute $create_trigger$
      create trigger nka_wari_auth_user_provisioning
      after insert on auth.users
      for each row
      execute function app_private.handle_new_auth_user()
    $create_trigger$;
  elsif v_existing_function <> v_expected_function then
    raise exception 'Trigger name nka_wari_auth_user_provisioning is already used by another function.';
  end if;
end;
$trigger$;

commit;

-- IMPORTANT: no backfill is included. Existing Auth identities are untouched.
-- Any future backfill must be a separate, explicitly reviewed operation using
-- an allowlist of genuine users. The two known test accounts must be excluded.
