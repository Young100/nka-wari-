-- CI ONLY. This is a minimal PostgreSQL test shim, not Supabase Auth.
-- It creates no external resources and contains no production credentials.

\set ON_ERROR_STOP on

do $bootstrap$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin;
  end if;
end
$bootstrap$;

create schema if not exists auth;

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
as $auth_uid$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
$auth_uid$;

grant usage on schema auth to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
grant usage on schema public to anon, authenticated;

-- Supabase-like default client table grants for this isolated test database.
-- Explicit REVOKE statements in the reviewed DDL still take precedence.
alter default privileges in schema public
  grant all on tables to anon, authenticated;
