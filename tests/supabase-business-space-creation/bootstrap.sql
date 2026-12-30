do $roles$ begin
 if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
 if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
end $roles$;
create schema auth;
create schema app_private;

create table auth.users (id uuid primary key);
create or replace function auth.uid()
returns uuid language sql stable
as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;

create table public.workspaces (
 id uuid primary key default gen_random_uuid(),
 type text not null check (type in ('personal','business')),
 owner_user_id uuid not null references auth.users(id),
 name text not null,
 status text not null default 'active',
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 unique(id,type)
);
create table public.workspace_members (
 workspace_id uuid not null references public.workspaces(id) on delete cascade,
 user_id uuid not null references auth.users(id),
 role text not null,
 status text not null,
 primary key(workspace_id,user_id)
);
create or replace function app_private.add_workspace_owner_membership()
returns trigger language plpgsql security definer set search_path to ''
as $$
begin
 insert into public.workspace_members(workspace_id,user_id,role,status)
 values(new.id,new.owner_user_id,'owner','active');
 return new;
end;
$$;
create trigger workspaces_add_owner_membership after insert on public.workspaces
for each row execute function app_private.add_workspace_owner_membership();

create table public.business_activities (
 id uuid primary key default gen_random_uuid(),
 workspace_id uuid not null references public.workspaces(id),
 workspace_type text not null default 'business' check (workspace_type='business'),
 name text not null,
 description text,
 status text not null default 'active',
 created_by uuid references auth.users(id),
 created_at timestamptz not null default now(),
 unique(id,workspace_id)
);
create table public.financial_accounts (
 id uuid primary key default gen_random_uuid(),
 workspace_id uuid not null,
 workspace_type text not null,
 activity_id uuid,
 name text not null,
 account_type text not null check (account_type in ('cash','mobile_money','bank','savings','other')),
 provider_code text,
 currency text not null default 'XOF',
 account_identifier text,
 description text,
 status text not null default 'active',
 created_by uuid not null references auth.users(id),
 created_at timestamptz not null default now(),
 foreign key(workspace_id,workspace_type) references public.workspaces(id,type),
 foreign key(activity_id,workspace_id) references public.business_activities(id,workspace_id)
);
grant usage on schema public, auth to authenticated;
