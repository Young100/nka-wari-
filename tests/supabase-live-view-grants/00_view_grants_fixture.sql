-- CI ONLY: disposable fixture for account balance view privilege tests.
\set ON_ERROR_STOP on

do $roles$
begin
  if not exists (select 1 from pg_catalog.pg_roles where rolname='anon') then
    create role anon nologin;
  end if;
  if not exists (select 1 from pg_catalog.pg_roles where rolname='authenticated') then
    create role authenticated nologin;
  end if;
  if not exists (select 1 from pg_catalog.pg_roles where rolname='service_role') then
    create role service_role nologin bypassrls;
  end if;
end
$roles$;

create table public.financial_accounts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  activity_id uuid,
  currency text not null,
  balance numeric(20,4) not null default 0
);

alter table public.financial_accounts enable row level security;
create policy financial_accounts_authenticated_none
on public.financial_accounts for select to authenticated using (false);

grant usage on schema public to anon, authenticated, service_role;
grant select on public.financial_accounts to authenticated, service_role;

create view public.account_balances
with (security_invoker = true)
as
select id as financial_account_id, workspace_id, activity_id, currency,
       balance::numeric(20,4) as balance
from public.financial_accounts;

create view public.account_available_balances
with (security_invoker = true)
as
select id as financial_account_id, workspace_id, activity_id, currency,
       balance::numeric(20,4) as posted_balance,
       0::numeric(20,4) as reserved_outgoing,
       balance::numeric(20,4) as available_balance
from public.financial_accounts;

-- Reproduce the broad pre-hardening grants observed in the live catalog.
grant all privileges on table public.account_available_balances
to anon, authenticated, service_role;
grant select on table public.account_balances to authenticated;
grant all privileges on table public.account_balances to service_role;

insert into public.financial_accounts(workspace_id,currency,balance)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','XOF',12500);
