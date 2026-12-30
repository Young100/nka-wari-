do $ begin create role authenticated; exception when duplicate_object then null; end $;
do $ begin create role anon; exception when duplicate_object then null; end $;
create schema auth;
create schema app_private;

create table auth.users (id uuid primary key);
create or replace function auth.uid()
returns uuid language sql stable
as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;

create table public.workspaces (
 id uuid primary key,
 type text not null,
 status text not null default 'active',
 unique (id,type)
);
create table public.business_activities (
 id uuid primary key,
 workspace_id uuid not null references public.workspaces(id),
 status text not null default 'active',
 unique(id,workspace_id)
);
create table public.financial_accounts (
 id uuid primary key,
 workspace_id uuid not null,
 workspace_type text not null,
 activity_id uuid,
 currency text not null,
 status text not null default 'active',
 foreign key(workspace_id,workspace_type) references public.workspaces(id,type),
 foreign key(activity_id,workspace_id) references public.business_activities(id,workspace_id)
);
create table public.transactions (
 id uuid primary key default gen_random_uuid(),
 workspace_id uuid not null,
 workspace_type text not null,
 activity_id uuid not null,
 transaction_type text not null,
 status text not null default 'draft',
 amount numeric(20,4) not null,
 currency text not null,
 financial_account_id uuid not null references public.financial_accounts(id),
 description text,
 category text not null default 'Opération courante',
 channel text not null default 'MANUAL',
 transaction_date timestamptz not null default now(),
 created_by uuid not null references auth.users(id),
 idempotency_key text,
 fee_amount numeric(20,4) not null default 0,
 transfer_status text,
 foreign key(workspace_id,workspace_type) references public.workspaces(id,type),
 foreign key(activity_id,workspace_id) references public.business_activities(id,workspace_id)
);
create table public.transaction_entries (
 id uuid primary key default gen_random_uuid(),
 transaction_id uuid not null references public.transactions(id),
 financial_account_id uuid not null references public.financial_accounts(id),
 amount numeric(20,4) not null,
 currency text not null,
 entry_role text not null
);
create table public.interspace_transfers (
 id uuid primary key default gen_random_uuid(),
 source_account_id uuid not null references public.financial_accounts(id),
 source_amount numeric(20,4) not null,
 fee_amount numeric(20,4) not null default 0,
 status text not null default 'pending_acceptance',
 expires_at timestamptz not null default now()+interval '7 days'
);

create or replace function app_private.has_permission(text,uuid,uuid default null)
returns boolean language sql stable security definer set search_path to ''
as $$ select (select auth.uid()) is not null $$;
create or replace function app_private.is_overdraft_allowed(uuid,uuid default null)
returns boolean language sql stable security definer set search_path to ''
as $$ select false $$;
create or replace function app_private.get_account_reserved_outgoing(uuid)
returns numeric language sql stable security definer set search_path to ''
as $$ select 0::numeric $$;
create or replace function app_private.validate_transaction(uuid)
returns jsonb language plpgsql security definer set search_path to ''
as $$
declare tx public.transactions%rowtype;
begin
 select * into tx from public.transactions where id=$1 for update;
 if not found then raise exception 'transaction not found'; end if;
 insert into public.transaction_entries(transaction_id,financial_account_id,amount,currency,entry_role)
 values(tx.id,tx.financial_account_id,-tx.amount,tx.currency,tx.transaction_type);
 update public.transactions set status='validated' where id=tx.id;
 return jsonb_build_object('transaction_id',tx.id,'status','validated');
end;
$$;
create or replace function app_private.guard_transfer_overdraft()
returns trigger language plpgsql as $$ begin return new; end $$;
create trigger guard_test_transfer before update of status on public.transactions
for each row execute function app_private.guard_transfer_overdraft();
create trigger guard_test_interspace before insert on public.interspace_transfers
for each row execute function app_private.guard_transfer_overdraft();

create view public.account_available_balances as
select fa.id as financial_account_id,
 coalesce((select sum(te.amount) from public.transaction_entries te
  join public.transactions t on t.id=te.transaction_id
  where te.financial_account_id=fa.id and t.status='validated'),0)::numeric(20,4) as posted_balance,
 app_private.get_account_reserved_outgoing(fa.id)::numeric(20,4) as reserved_outgoing,
 (coalesce((select sum(te.amount) from public.transaction_entries te
  join public.transactions t on t.id=te.transaction_id
  where te.financial_account_id=fa.id and t.status='validated'),0)
  - app_private.get_account_reserved_outgoing(fa.id))::numeric(20,4) as available_balance
from public.financial_accounts fa;

grant usage on schema app_private to authenticated;
grant usage on schema public to authenticated;
