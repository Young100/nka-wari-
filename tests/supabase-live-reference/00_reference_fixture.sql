-- CI ONLY: reduced fixture of the live Supabase UUID/workspace model.
\set ON_ERROR_STOP on

do $roles$
begin
  if not exists (select 1 from pg_catalog.pg_roles where rolname='anon') then execute 'create role anon nologin'; end if;
  if not exists (select 1 from pg_catalog.pg_roles where rolname='authenticated') then execute 'create role authenticated nologin'; end if;
  if not exists (select 1 from pg_catalog.pg_roles where rolname='service_role') then execute 'create role service_role nologin'; end if;
end
$roles$;

create schema app_private;

create table public.workspaces (
  id uuid primary key,
  type text not null check (type in ('personal','business')),
  name text not null
);

create table public.business_activities (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  workspace_type text not null default 'business' check (workspace_type='business'),
  name text not null,
  description text,
  status text not null default 'active',
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.transactions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id),
  transaction_type text not null,
  transaction_date timestamptz not null default now(),
  created_at timestamptz not null default now(),
  reference text
);

create table public.interspace_transfers (
  id uuid primary key default gen_random_uuid(),
  source_workspace_id uuid not null references public.workspaces(id),
  created_at timestamptz not null default now()
);

insert into public.workspaces(id,type,name) values
 ('20000000-0000-4000-8000-000000000001','business','Workspace professionnel CI'),
 ('20000000-0000-4000-8000-000000000002','personal','Workspace personnel CI');

-- Intentionally no business activity, transaction or transfer rows:
-- reference foundation v1 is a pre-data cutover migration and must fail closed
-- if any of these three live tables already contain data.
