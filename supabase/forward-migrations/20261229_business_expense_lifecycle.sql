-- Nka Wari — forward-only candidate migration.
-- This is intentionally NOT in supabase/migrations: the hosted project's
-- historical migration bodies have not yet been recovered. The candidate has
-- been exercised against an isolated PostgreSQL fixture and reconciled with a
-- read-only 2026-12-29 hosted catalog inspection; it has NOT been applied to production.
begin;

-- One canonical supplier record per business workspace and normalized name.
-- Supplier balances are never stored here: they are derived from expenses and
-- their ledger-backed payments, preventing a second payable balance source.
create table if not exists public.business_suppliers (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  workspace_type text not null default 'business' check (workspace_type = 'business'),
  name text not null check (char_length(btrim(name)) between 1 and 180),
  normalized_name text not null check (normalized_name = lower(btrim(name))),
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint business_suppliers_workspace_fk
    foreign key (workspace_id, workspace_type) references public.workspaces(id, type) on delete restrict,
  constraint business_suppliers_id_workspace_uq unique (id, workspace_id),
  constraint business_suppliers_name_uq unique (workspace_id, normalized_name)
);
alter table public.business_suppliers enable row level security;
revoke all on public.business_suppliers from public, anon, authenticated;

create table if not exists public.business_expenses (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  workspace_type text not null default 'business' check (workspace_type = 'business'),
  activity_id uuid not null,
  label text not null check (char_length(btrim(label)) between 1 and 180),
  supplier_name text not null check (char_length(btrim(supplier_name)) between 1 and 180),
  supplier_id uuid not null,
  category text not null check (char_length(btrim(category)) between 1 and 100),
  channel text not null check (channel in ('CASH','BANK_TRANSFER','MOBILE_MONEY_MANUAL','CARD','MANUAL')),
  amount numeric(20,4) not null check (amount > 0),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  status text not null check (status in ('committed','payable','paid','cancelled')),
  requested_status text not null check (requested_status in ('committed','payable','paid')),
  reservation_account_id uuid,
  due_date date,
  idempotency_key uuid not null,
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint business_expenses_workspace_fk
    foreign key (workspace_id, workspace_type) references public.workspaces(id, type) on delete restrict,
  constraint business_expenses_supplier_fk
    foreign key (supplier_id, workspace_id) references public.business_suppliers(id, workspace_id) on delete restrict,
  constraint business_expenses_activity_fk
    foreign key (activity_id, workspace_id) references public.business_activities(id, workspace_id) on delete restrict,
  constraint business_expenses_reservation_account_fk
    foreign key (reservation_account_id) references public.financial_accounts(id) on delete restrict,
  constraint business_expenses_reservation_state_check
    check ((status = 'committed' and reservation_account_id is not null)
      or status <> 'committed')
);

-- Backfill supplier identities for safe re-application and future schema evolution.
insert into public.business_suppliers(workspace_id,workspace_type,name,normalized_name,created_by)
select distinct on (e.workspace_id, lower(btrim(e.supplier_name)))
 e.workspace_id,'business',btrim(e.supplier_name),lower(btrim(e.supplier_name)),e.created_by
from public.business_expenses e
where char_length(btrim(e.supplier_name)) between 1 and 180
order by e.workspace_id,lower(btrim(e.supplier_name)),e.created_at
on conflict (workspace_id,normalized_name) do nothing;

alter table public.business_expenses add column if not exists supplier_id uuid;
update public.business_expenses e
set supplier_id=s.id
from public.business_suppliers s
where s.workspace_id=e.workspace_id
 and s.normalized_name=lower(btrim(e.supplier_name))
 and e.supplier_id is null;
alter table public.business_expenses alter column supplier_id set not null;
do $supplier_fk$
begin
 if not exists(select 1 from pg_constraint where conname='business_expenses_supplier_fk'
   and conrelid='public.business_expenses'::regclass) then
  alter table public.business_expenses add constraint business_expenses_supplier_fk
   foreign key (supplier_id,workspace_id)
   references public.business_suppliers(id,workspace_id) on delete restrict;
 end if;
end;
$supplier_fk$;

create index if not exists business_expenses_supplier_idx
 on public.business_expenses(supplier_id,created_at desc);

create unique index if not exists business_expenses_idempotency_uq
  on public.business_expenses(workspace_id, idempotency_key);
create index if not exists business_expenses_workspace_status_idx
  on public.business_expenses(workspace_id, status, created_at desc);
create index if not exists business_expenses_reservation_idx
  on public.business_expenses(reservation_account_id)
  where status = 'committed';

create table if not exists public.business_expense_payments (
  id uuid primary key default gen_random_uuid(),
  expense_id uuid not null references public.business_expenses(id) on delete restrict,
  financial_account_id uuid not null references public.financial_accounts(id) on delete restrict,
  transaction_id uuid not null unique references public.transactions(id) on delete restrict,
  amount numeric(20,4) not null check (amount > 0),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  idempotency_key uuid not null unique,
  paid_by uuid not null references auth.users(id) on delete restrict,
  paid_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index if not exists business_expense_payments_expense_idx
  on public.business_expense_payments(expense_id, paid_at desc);

alter table public.business_expenses enable row level security;
alter table public.business_expense_payments enable row level security;

drop policy if exists business_expenses_read_authorized on public.business_expenses;
create policy business_expenses_read_authorized
  on public.business_expenses for select to authenticated
  using (app_private.has_permission('transactions.read', workspace_id, activity_id));

drop policy if exists business_expense_payments_read_authorized on public.business_expense_payments;
create policy business_expense_payments_read_authorized
  on public.business_expense_payments for select to authenticated
  using (exists (
    select 1 from public.business_expenses e
    where e.id = expense_id
      and app_private.has_permission('transactions.read', e.workspace_id, e.activity_id)
  ));

revoke all on public.business_expenses from anon, authenticated;
revoke all on public.business_expense_payments from anon, authenticated;
grant select on public.business_expenses, public.business_expense_payments to authenticated;

-- Preserve the existing transfer and pending-transaction reservations while
-- adding committed business expenses to the same account-availability view.
create or replace function app_private.get_account_reserved_outgoing(target_account_id uuid)
returns numeric
language plpgsql stable security definer
set search_path to ''
as $$
declare
 account_row public.financial_accounts%rowtype;
 result numeric(20,4);
begin
 if (select auth.uid()) is null then
  raise exception 'Authentication required' using errcode='42501';
 end if;
 select * into account_row from public.financial_accounts where id=target_account_id;
 if not found or not app_private.has_permission('accounts.read',account_row.workspace_id,account_row.activity_id) then
  raise exception 'Account not accessible' using errcode='42501';
 end if;
 select (
  coalesce((select sum(it.source_amount+it.fee_amount)
   from public.interspace_transfers it
   where it.source_account_id=target_account_id
    and it.status='pending_acceptance' and it.expires_at>now()),0)
  +
  coalesce((select sum(case when t.transaction_type='transfer'
    then t.amount+t.fee_amount else t.amount end)
   from public.transactions t
   where t.financial_account_id=target_account_id and t.status='pending'
    and (t.transaction_type in ('expense','withdrawal')
      or (t.transaction_type='transfer' and t.transfer_status in ('processing','completed')))),0)
  +
  coalesce((select sum(greatest(0,e.amount-coalesce((
    select sum(p.amount) from public.business_expense_payments p where p.expense_id=e.id
   ),0)))
   from public.business_expenses e
   where e.reservation_account_id=target_account_id and e.status='committed'),0)
 )::numeric(20,4) into result;
 return coalesce(result,0);
end;
$$;

create or replace function public.pay_business_expense(
 target_expense_id uuid,
 target_financial_account_id uuid,
 target_amount numeric default null,
 target_idempotency_key uuid default null
) returns jsonb
language plpgsql security definer
set search_path to ''
as $$
declare
 actor_id uuid := (select auth.uid());
 expense_row public.business_expenses%rowtype;
 account_row public.financial_accounts%rowtype;
 payment_amount numeric(20,4);
 already_paid numeric(20,4);
 posted_balance numeric(20,4);
 reserved_amount numeric(20,4);
 transaction_id uuid;
 payment_id uuid;
 existing_payment public.business_expense_payments%rowtype;
begin
 if actor_id is null then raise exception 'Authentication required' using errcode='42501'; end if;
 if target_idempotency_key is null then raise exception 'Idempotency key is required' using errcode='22023'; end if;

 select p.* into existing_payment from public.business_expense_payments p
 join public.business_expenses e on e.id=p.expense_id
 where p.idempotency_key=target_idempotency_key
  and app_private.has_permission('transactions.create',e.workspace_id,e.activity_id)
  and app_private.has_permission('transactions.validate',e.workspace_id,e.activity_id);
 if found then
  if existing_payment.expense_id<>target_expense_id
   or existing_payment.financial_account_id<>target_financial_account_id
   or (target_amount is not null and existing_payment.amount<>target_amount) then
   raise exception 'Idempotency key conflict' using errcode='23505';
  end if;
  return jsonb_build_object('expense_id',existing_payment.expense_id,'payment_id',existing_payment.id,
    'transaction_id',existing_payment.transaction_id,'amount',existing_payment.amount,'idempotent_replay',true);
 end if;

 select * into expense_row from public.business_expenses where id=target_expense_id for update;
 if not found then raise exception 'Business expense not found' using errcode='P0002'; end if;
 -- Recheck after taking the expense lock: concurrent retries with the same key
 -- must return the committed payment instead of attempting a second debit.
 select p.* into existing_payment from public.business_expense_payments p
 join public.business_expenses e on e.id=p.expense_id
 where p.idempotency_key=target_idempotency_key
  and app_private.has_permission('transactions.create',e.workspace_id,e.activity_id)
  and app_private.has_permission('transactions.validate',e.workspace_id,e.activity_id);
 if found then
  if existing_payment.expense_id<>target_expense_id
   or existing_payment.financial_account_id<>target_financial_account_id
   or (target_amount is not null and existing_payment.amount<>target_amount) then
   raise exception 'Idempotency key conflict' using errcode='23505';
  end if;
  return jsonb_build_object('expense_id',existing_payment.expense_id,'payment_id',existing_payment.id,
    'transaction_id',existing_payment.transaction_id,'amount',existing_payment.amount,'idempotent_replay',true);
 end if;
 if not app_private.has_permission('transactions.create',expense_row.workspace_id,expense_row.activity_id)
  or not app_private.has_permission('transactions.validate',expense_row.workspace_id,expense_row.activity_id) then
  raise exception 'Missing permission to pay business expense' using errcode='42501';
 end if;
 if expense_row.status not in ('committed','payable') then
  raise exception 'Expense is not payable in its current state' using errcode='55000';
 end if;

 select * into account_row from public.financial_accounts
 where id=target_financial_account_id for update;
 if not found or account_row.status<>'active'
  or account_row.workspace_id<>expense_row.workspace_id
  or account_row.workspace_type<>'business'
  or account_row.activity_id is distinct from expense_row.activity_id
  or account_row.currency<>expense_row.currency then
  raise exception 'Payment account is invalid for this expense' using errcode='23514';
 end if;
 if not app_private.has_permission('accounts.read',account_row.workspace_id,account_row.activity_id) then
  raise exception 'Payment account is not accessible' using errcode='42501';
 end if;

 select coalesce(sum(p.amount),0) into already_paid
 from public.business_expense_payments p where p.expense_id=expense_row.id;
 payment_amount:=coalesce(target_amount,expense_row.amount-already_paid);
 if payment_amount<=0 or payment_amount>expense_row.amount-already_paid
  or (expense_row.currency='XOF' and payment_amount<>trunc(payment_amount)) then
  raise exception 'Payment amount exceeds the outstanding expense amount' using errcode='22023';
 end if;

 select coalesce(sum(te.amount),0)::numeric(20,4) into posted_balance
 from public.transaction_entries te
 join public.transactions t on t.id=te.transaction_id
 where te.financial_account_id=account_row.id and t.status='validated';
 reserved_amount:=app_private.get_account_reserved_outgoing(account_row.id);
 if expense_row.status='committed' and expense_row.reservation_account_id=account_row.id then
  reserved_amount:=greatest(0,reserved_amount-(expense_row.amount-already_paid));
 end if;
 if not app_private.is_overdraft_allowed(account_row.workspace_id,account_row.activity_id)
  and posted_balance-reserved_amount<payment_amount then
  raise exception 'Insufficient available balance for this expense payment' using errcode='23514';
 end if;

 insert into public.transactions(
  workspace_id,workspace_type,activity_id,transaction_type,status,amount,currency,
  financial_account_id,description,category,channel,transaction_date,created_by,idempotency_key
 ) values (
  expense_row.workspace_id,'business',expense_row.activity_id,'expense','draft',
  payment_amount,expense_row.currency,account_row.id,
  'Dépense professionnelle — '||expense_row.label,expense_row.category,expense_row.channel,now(),actor_id,
  'expense:'||target_idempotency_key::text
 ) returning id into transaction_id;

 -- Register the payment inside this transaction before ledger validation.
 -- The reservation guard then sees that this debit consumes this expense's own
 -- reserved amount, while continuing to protect every other outstanding reserve.
 insert into public.business_expense_payments(
  expense_id,financial_account_id,transaction_id,amount,currency,idempotency_key,paid_by
 ) values (
  expense_row.id,account_row.id,transaction_id,payment_amount,expense_row.currency,target_idempotency_key,actor_id
 ) returning id into payment_id;

 perform app_private.validate_transaction(transaction_id);

 select coalesce(sum(p.amount),0) into already_paid
 from public.business_expense_payments p where p.expense_id=expense_row.id;
 update public.business_expenses
 set status=case
   when already_paid>=expense_row.amount then 'paid'
   when expense_row.status='committed' then 'committed'
   else 'payable'
  end,
  updated_at=now()
 where id=expense_row.id;

 return jsonb_build_object('expense_id',expense_row.id,'payment_id',payment_id,
  'transaction_id',transaction_id,'amount',payment_amount,'total_paid',already_paid,
  'remaining_amount',expense_row.amount-already_paid,'status',
  case when already_paid>=expense_row.amount then 'paid'
   when expense_row.status='committed' then 'committed' else 'payable' end,
  'idempotent_replay',false);
end;
$$;

create or replace function public.create_business_expense(
 target_workspace_id uuid,
 target_activity_id uuid,
 target_label text,
 target_supplier_name text,
 target_category text,
 target_channel text,
 target_amount numeric,
 target_currency text,
 target_status text,
 target_reservation_account_id uuid,
 target_due_date date,
 target_idempotency_key uuid,
 target_payment_account_id uuid default null
) returns jsonb
language plpgsql security definer
set search_path to ''
as $$
declare
 actor_id uuid := (select auth.uid());
 workspace_row public.workspaces%rowtype;
 account_row public.financial_accounts%rowtype;
 expense_row public.business_expenses%rowtype;
 existing_row public.business_expenses%rowtype;
 supplier_id uuid;
 posted_balance numeric(20,4);
 reserved_amount numeric(20,4);
begin
 if actor_id is null then raise exception 'Authentication required' using errcode='42501'; end if;
 if target_idempotency_key is null then raise exception 'Idempotency key is required' using errcode='22023'; end if;
 if target_status not in ('committed','payable','paid') then raise exception 'Invalid expense status' using errcode='22023'; end if;
 if target_amount is null or target_amount<=0 or target_amount>9999999999999999.9999
  or (target_currency='XOF' and target_amount<>trunc(target_amount)) then
  raise exception 'Invalid expense amount' using errcode='22023';
 end if;
 if target_currency not in ('XOF','EUR','USD') then raise exception 'Invalid expense currency' using errcode='22023'; end if;
 if target_channel not in ('CASH','BANK_TRANSFER','MOBILE_MONEY_MANUAL','CARD','MANUAL') then raise exception 'Invalid expense channel' using errcode='22023'; end if;
 if char_length(btrim(coalesce(target_label,''))) not between 1 and 180
  or char_length(btrim(coalesce(target_supplier_name,''))) not between 1 and 180
  or char_length(btrim(coalesce(target_category,''))) not between 1 and 100 then
  raise exception 'Invalid expense text fields' using errcode='22023';
 end if;
 if not app_private.has_permission('transactions.create',target_workspace_id,target_activity_id) then
  raise exception 'Missing transactions.create permission' using errcode='42501';
 end if;
 -- Serialize same-workspace creation so concurrent retries with the same key
 -- observe the first committed row and return it as an idempotent replay.
 perform pg_advisory_xact_lock(hashtextextended(target_workspace_id::text||':'||target_idempotency_key::text,0));
 select * into workspace_row from public.workspaces
 where id=target_workspace_id and type='business' and status='active';
 if not found then raise exception 'Business workspace not found' using errcode='P0002'; end if;
 if not exists(select 1 from public.business_activities
  where id=target_activity_id and workspace_id=target_workspace_id and status='active') then
  raise exception 'Business activity not found' using errcode='P0002';
 end if;

 select * into existing_row from public.business_expenses
 where workspace_id=target_workspace_id and idempotency_key=target_idempotency_key;
 if found then
  if existing_row.activity_id<>target_activity_id or existing_row.requested_status<>target_status
   or existing_row.due_date is distinct from target_due_date or existing_row.label<>btrim(target_label)
   or existing_row.supplier_name<>btrim(target_supplier_name) or existing_row.category<>btrim(target_category)
   or existing_row.channel<>target_channel
   or existing_row.amount<>target_amount or existing_row.currency<>target_currency
   or existing_row.reservation_account_id is distinct from target_reservation_account_id
   or (target_status='paid' and not exists (
    select 1 from public.business_expense_payments p
    where p.expense_id=existing_row.id and p.financial_account_id=target_payment_account_id
     and p.amount=target_amount and p.idempotency_key=target_idempotency_key
   )) then
   raise exception 'Idempotency key conflict' using errcode='23505';
  end if;
  return jsonb_build_object('expense_id',existing_row.id,'status',existing_row.status,'idempotent_replay',true);
 end if;

 if target_status='committed' then
  if target_reservation_account_id is null then raise exception 'A reservation account is required for an engaged expense' using errcode='22023'; end if;
  select * into account_row from public.financial_accounts
  where id=target_reservation_account_id for update;
  if not found or account_row.status<>'active' or account_row.workspace_id<>target_workspace_id
   or account_row.activity_id is distinct from target_activity_id or account_row.currency<>target_currency then
   raise exception 'Reservation account is invalid for this expense' using errcode='23514';
  end if;
  if not app_private.has_permission('accounts.read',account_row.workspace_id,account_row.activity_id) then
   raise exception 'Reservation account is not accessible' using errcode='42501';
  end if;
  select coalesce(sum(te.amount),0)::numeric(20,4) into posted_balance
  from public.transaction_entries te join public.transactions t on t.id=te.transaction_id
  where te.financial_account_id=account_row.id and t.status='validated';
  reserved_amount:=app_private.get_account_reserved_outgoing(account_row.id);
  if not app_private.is_overdraft_allowed(account_row.workspace_id,account_row.activity_id)
   and posted_balance-reserved_amount<target_amount then
   raise exception 'Insufficient available balance to reserve this expense' using errcode='23514';
  end if;
 elsif target_reservation_account_id is not null then
  raise exception 'Only engaged expenses can reserve an account' using errcode='22023';
 end if;

 insert into public.business_suppliers(
  workspace_id,workspace_type,name,normalized_name,created_by
 ) values (
  target_workspace_id,'business',btrim(target_supplier_name),lower(btrim(target_supplier_name)),actor_id
 )
 on conflict (workspace_id,normalized_name)
 do update set name=excluded.name,updated_at=now()
 returning id into supplier_id;

 insert into public.business_expenses(
  workspace_id,workspace_type,activity_id,label,supplier_name,supplier_id,category,channel,amount,currency,
  status,requested_status,reservation_account_id,due_date,idempotency_key,created_by
 ) values (
  target_workspace_id,'business',target_activity_id,btrim(target_label),btrim(target_supplier_name),
  supplier_id,target_category,target_channel,target_amount,target_currency,
  case when target_status='paid' then 'payable' else target_status end,
  target_status,
  case when target_status='committed' then target_reservation_account_id else null end,
  target_due_date,target_idempotency_key,actor_id
 ) returning * into expense_row;

 if target_status='paid' then
  if target_payment_account_id is null then raise exception 'Payment account is required for a paid expense' using errcode='22023'; end if;
  perform public.pay_business_expense(expense_row.id,target_payment_account_id,target_amount,target_idempotency_key);
  select * into expense_row from public.business_expenses where id=expense_row.id;
 end if;

 return jsonb_build_object('expense_id',expense_row.id,'status',expense_row.status,'idempotent_replay',false);
end;
$$;

create or replace function public.cancel_business_expense(target_expense_id uuid)
returns jsonb
language plpgsql security definer
set search_path to ''
as $$
declare
 actor_id uuid := (select auth.uid());
 expense_row public.business_expenses%rowtype;
begin
 if actor_id is null then raise exception 'Authentication required' using errcode='42501'; end if;
 select * into expense_row from public.business_expenses where id=target_expense_id for update;
 if not found then raise exception 'Business expense not found' using errcode='P0002'; end if;
 if not app_private.has_permission('transactions.create',expense_row.workspace_id,expense_row.activity_id) then
  raise exception 'Missing permission to cancel business expense' using errcode='42501';
 end if;
 if expense_row.status='cancelled' then
  return jsonb_build_object('expense_id',expense_row.id,'status','cancelled','idempotent_replay',true);
 end if;
 if expense_row.status not in ('committed','payable') then
  raise exception 'Only unpaid expenses can be cancelled' using errcode='55000';
 end if;
 if exists(select 1 from public.business_expense_payments where expense_id=expense_row.id) then
  raise exception 'An expense with payments cannot be cancelled' using errcode='23514';
 end if;
 update public.business_expenses set status='cancelled',updated_at=now()
 where id=expense_row.id;
 return jsonb_build_object('expense_id',expense_row.id,'status','cancelled');
end;
$$;


-- Keep the legacy transfer guards in sync with the shared reservation ledger.
-- Both internal transfers and interspace requests must see committed expenses.
create or replace function app_private.guard_transfer_overdraft()
returns trigger
language plpgsql
security definer
set search_path to ''
as $guard_transfer_overdraft$
declare
 account_row public.financial_accounts%rowtype;
 posted_balance numeric(20,4);
 reserved_amount numeric(20,4);
 required_amount numeric(20,4);
begin
 if tg_table_name='interspace_transfers' and tg_op='INSERT' then
  select * into account_row from public.financial_accounts
  where id=new.source_account_id for update;
  if not found then raise exception 'Source account not found' using errcode='23503'; end if;
  if not app_private.is_overdraft_allowed(account_row.workspace_id,account_row.activity_id) then
   select coalesce(sum(te.amount),0)::numeric(20,4) into posted_balance
   from public.transaction_entries te
   join public.transactions t on t.id=te.transaction_id
   where te.financial_account_id=account_row.id and t.status='validated';
   select (
    coalesce((select sum(it.source_amount+it.fee_amount)
     from public.interspace_transfers it
     where it.source_account_id=account_row.id
      and it.status='pending_acceptance' and it.expires_at>now()),0)
    +
    coalesce((select sum(case when t.transaction_type='transfer'
      then t.amount+t.fee_amount else t.amount end)
     from public.transactions t
     where t.financial_account_id=account_row.id and t.status='pending'
      and (t.transaction_type in ('expense','withdrawal')
       or (t.transaction_type='transfer' and t.transfer_status in ('processing','completed')))),0)
    +
    coalesce((select sum(greatest(0,e.amount-coalesce((
      select sum(p.amount) from public.business_expense_payments p where p.expense_id=e.id
     ),0)))
     from public.business_expenses e
     where e.reservation_account_id=account_row.id and e.status='committed'),0)
   )::numeric(20,4) into reserved_amount;
   required_amount:=new.source_amount+new.fee_amount;
   if posted_balance-reserved_amount<required_amount then
    raise exception 'Insufficient available balance for this interspace transfer' using errcode='23514';
   end if;
  end if;
  return new;
 end if;

 if tg_table_name='transactions' and tg_op='UPDATE'
  and new.status='validated' and old.status is distinct from new.status
  and new.transaction_type in ('transfer','interspace_transfer_out','expense','withdrawal') then
  select * into account_row from public.financial_accounts
  where id=new.financial_account_id for update;
  if not found then raise exception 'Source account not found' using errcode='23503'; end if;
  select coalesce(sum(te.amount),0)::numeric(20,4) into posted_balance
   from public.transaction_entries te
   join public.transactions t on t.id=te.transaction_id
   where te.financial_account_id=account_row.id and t.status='validated';
   select (
    coalesce((select sum(it.source_amount+it.fee_amount)
     from public.interspace_transfers it
     where it.source_account_id=account_row.id
      and it.status='pending_acceptance' and it.expires_at>now()),0)
    +
    coalesce((select sum(case when t.transaction_type='transfer'
      then t.amount+t.fee_amount else t.amount end)
     from public.transactions t
     where t.financial_account_id=account_row.id and t.status='pending'
      and (t.transaction_type in ('expense','withdrawal')
       or (t.transaction_type='transfer' and t.transfer_status in ('processing','completed')))),0)
    +
    coalesce((select sum(greatest(0,e.amount-coalesce((
      select sum(p.amount) from public.business_expense_payments p where p.expense_id=e.id
     ),0)))
     from public.business_expenses e
     where e.reservation_account_id=account_row.id and e.status='committed'),0)
   )::numeric(20,4) into reserved_amount;
   if new.transaction_type in ('expense','withdrawal') then
    -- Pending outgoing rows already include the current transaction in the
    -- reservation total; remove it before checking the protected remainder.
    if old.status='pending' then
     reserved_amount:=greatest(0,reserved_amount-new.amount);
    end if;
    -- Preserve the existing manual-expense overdraft policy when no other
    -- outgoing reservation exists, but never consume funds reserved elsewhere.
    if reserved_amount>0 and posted_balance-reserved_amount<new.amount then
     raise exception 'Insufficient unreserved balance for this expense' using errcode='23514';
    end if;
   elsif not app_private.is_overdraft_allowed(account_row.workspace_id,account_row.activity_id) then
    if new.transaction_type='interspace_transfer_out' then
     -- The pending request already reserves its source amount and fee.
     if posted_balance<reserved_amount then
      raise exception 'Available balance no longer covers all reserved transfers and expenses' using errcode='23514';
     end if;
    else
     required_amount:=new.amount+coalesce(new.fee_amount,0);
     if posted_balance-reserved_amount<required_amount then
      raise exception 'Insufficient available balance for this transfer' using errcode='23514';
     end if;
    end if;
   end if;
  end if;
 return new;
end;
$guard_transfer_overdraft$;


-- A reserved account cannot be archived or closed while an expense still
-- depends on its reservation; otherwise the commitment becomes stranded.
create or replace function app_private.guard_expense_reservation_account()
returns trigger
language plpgsql
security definer
set search_path to ''
as $guard_expense_reservation_account$
begin
 if old.status is distinct from new.status
  and new.status in ('archived','closed')
  and exists (
   select 1 from public.business_expenses e
   where e.reservation_account_id=old.id and e.status='committed'
  ) then
  raise exception 'Account has committed business expense reservations'
   using errcode='23514';
 end if;
 return new;
end;
$guard_expense_reservation_account$;

drop trigger if exists financial_accounts_guard_expense_reservation on public.financial_accounts;
create trigger financial_accounts_guard_expense_reservation
before update of status on public.financial_accounts
for each row execute function app_private.guard_expense_reservation_account();


revoke all on function app_private.guard_transfer_overdraft() from public, anon, authenticated;
revoke all on function app_private.guard_expense_reservation_account() from public, anon, authenticated;

revoke all on function public.create_business_expense(uuid,uuid,text,text,text,text,numeric,text,text,uuid,date,uuid,uuid) from public, anon;
revoke all on function public.pay_business_expense(uuid,uuid,numeric,uuid) from public, anon;
revoke all on function public.cancel_business_expense(uuid) from public, anon;
grant execute on function public.create_business_expense(uuid,uuid,text,text,text,text,numeric,text,text,uuid,date,uuid,uuid) to authenticated;
grant execute on function public.pay_business_expense(uuid,uuid,numeric,uuid) to authenticated;
grant execute on function public.cancel_business_expense(uuid) to authenticated;

commit;
