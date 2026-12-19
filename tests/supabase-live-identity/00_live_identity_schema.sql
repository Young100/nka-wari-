-- CI ONLY: minimal fixture matching the deployed identity model.
-- These are synthetic test UUIDs, not the real Auth test-account identifiers.

\set ON_ERROR_STOP on

do $roles$
begin
  if not exists (select 1 from pg_catalog.pg_roles where rolname = 'anon') then
    create role anon nologin;
  end if;
  if not exists (select 1 from pg_catalog.pg_roles where rolname = 'authenticated') then
    create role authenticated nologin;
  end if;
end
$roles$;

create schema auth;
create schema app_private;

create table auth.users (
  id uuid primary key,
  email text unique,
  raw_user_meta_data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create or replace function auth.uid()
returns uuid
language sql
stable
set search_path = ''
as $function$
  select nullif(pg_catalog.current_setting('request.jwt.claim.sub', true), '')::uuid;
$function$;

create table public.user_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text,
  avatar_path text,
  locale text not null default 'fr',
  timezone text not null default 'Africa/Ouagadougou',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint user_profiles_display_name_length
    check (display_name is null or (char_length(display_name) between 1 and 120)),
  constraint user_profiles_locale_length
    check (char_length(locale) between 2 and 10)
);

create table public.workspaces (
  id uuid primary key default gen_random_uuid(),
  type text not null check (type in ('personal','business')),
  owner_user_id uuid not null references auth.users(id) on delete restrict,
  name text not null check (char_length(btrim(name)) between 1 and 120),
  status text not null default 'active'
    check (status in ('active','suspended','archived')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id,type)
);

create unique index workspaces_one_personal_per_owner
  on public.workspaces(owner_user_id)
  where type = 'personal';

create table public.workspace_members (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('owner','admin','accountant','member')),
  status text not null default 'active' check (status in ('active','suspended')),
  permission_overrides jsonb not null default '{}'::jsonb
    check (jsonb_typeof(permission_overrides) = 'object'),
  joined_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (workspace_id,user_id)
);

-- Match the existing live workspace-owner trigger.
create or replace function app_private.add_workspace_owner_membership()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  insert into public.workspace_members (workspace_id,user_id,role,status)
  values (new.id,new.owner_user_id,'owner','active');
  return new;
end;
$function$;

revoke all on function app_private.add_workspace_owner_membership()
  from public, anon, authenticated;

create trigger workspaces_add_owner_membership
after insert on public.workspaces
for each row execute function app_private.add_workspace_owner_membership();

-- RLS and grants mirror the identity tables' client-facing shape.
alter table public.user_profiles enable row level security;
alter table public.workspaces enable row level security;
alter table public.workspace_members enable row level security;

grant usage on schema public to anon, authenticated;
grant usage on schema auth to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
grant select, insert, update, delete on public.user_profiles to authenticated;
grant select, insert, update, delete on public.workspaces to authenticated;
grant select, insert, update, delete on public.workspace_members to authenticated;

create policy profile_select_own on public.user_profiles
for select to authenticated
using (id = (select auth.uid()));

create policy profile_insert_own on public.user_profiles
for insert to authenticated
with check (id = (select auth.uid()));

create policy profile_update_own on public.user_profiles
for update to authenticated
using (id = (select auth.uid()))
with check (id = (select auth.uid()));

create policy workspace_insert_as_owner on public.workspaces
for insert to authenticated
with check (owner_user_id = (select auth.uid()));

create policy workspace_select_member on public.workspaces
for select to authenticated
using (
  exists (
    select 1 from public.workspace_members wm
    where wm.workspace_id = id and wm.user_id = (select auth.uid())
  )
);

create policy workspace_members_select_member on public.workspace_members
for select to authenticated
using (user_id = (select auth.uid()));

-- Synthetic pre-existing test identities. The provisioning trigger is not
-- installed yet, so these remain untouched when the draft is later applied.
insert into auth.users (id,email,raw_user_meta_data) values
  ('10000000-0000-4000-8000-000000000001','synthetic-test-one@example.invalid','{}'::jsonb),
  ('10000000-0000-4000-8000-000000000002','synthetic-test-two@example.invalid','{}'::jsonb);
