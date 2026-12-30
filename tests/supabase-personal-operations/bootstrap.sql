do $roles$ begin
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role nologin; end if;
end $roles$;
create schema auth;
create table auth.users(id uuid primary key);
create or replace function auth.uid()
returns uuid language sql stable
as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;

create table public.workspaces(
 id uuid primary key,
 type text not null check(type in ('personal','business')),
 owner_user_id uuid not null references auth.users(id),
 status text not null default 'active',
 unique(id,type)
);
create table public.workspace_members(
 workspace_id uuid not null references public.workspaces(id),
 user_id uuid not null references auth.users(id),
 role text not null,
 status text not null,
 primary key(workspace_id,user_id)
);
create table public.financial_accounts(
 id uuid primary key,
 workspace_id uuid not null,
 workspace_type text not null,
 name text not null,
 currency text not null,
 foreign key(workspace_id,workspace_type) references public.workspaces(id,type)
);
grant usage on schema public, auth to authenticated;
grant execute on function auth.uid() to authenticated;
grant select on public.workspaces, public.workspace_members, public.financial_accounts to authenticated;
