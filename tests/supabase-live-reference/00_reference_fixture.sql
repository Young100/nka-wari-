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

-- Existing rows exercise reference preservation, sequence seeding and backfills.
insert into public.business_activities(id,workspace_id,name,created_at) values
 ('21000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','Activité historique','2024-01-01T00:00:00Z');

insert into public.transactions(id,workspace_id,transaction_type,transaction_date,created_at,reference) values
 ('30000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','income','2025-01-01T10:00:00Z','2025-01-01T10:00:00Z','NW-2025-000005'),
 ('30000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000001','expense','2025-02-01T10:00:00Z','2025-02-01T10:00:00Z',null),
 ('30000000-0000-4000-8000-000000000003','20000000-0000-4000-8000-000000000001','transfer','2025-03-01T10:00:00Z','2025-03-01T10:00:00Z',null);

insert into public.interspace_transfers(id,source_workspace_id,created_at) values
 ('40000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','2025-04-01T10:00:00Z');
