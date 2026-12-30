-- Nka Wari — rollback guard for the business expense lifecycle migration.
-- Use ONLY if the forward migration succeeded but the feature has not been
-- enabled and no business expense/supplier/payment rows have been created.
-- This script aborts rather than deleting any expense-related data.
begin;

do $guard$
begin
  if to_regclass('public.business_suppliers') is null
     or to_regclass('public.business_expenses') is null
     or to_regclass('public.business_expense_payments') is null then
    raise exception 'Expense lifecycle schema is incomplete; inspect manually before rollback';
  end if;

  if exists (select 1 from public.business_suppliers)
     or exists (select 1 from public.business_expenses)
     or exists (select 1 from public.business_expense_payments) then
    raise exception 'Rollback refused: expense lifecycle contains data; use a forward fix or restore plan';
  end if;
end;
$guard$;

-- Restore the exact pre-migration function bodies captured from production
-- before deployment. Keep both existing trigger bindings intact.
create or replace function app_private.get_account_reserved_outgoing(target_account_id uuid)
returns numeric
language plpgsql stable security definer
set search_path to ''
as $$
declare
 account_row public.financial_accounts%rowtype;
 result numeric(20,4);
begin
 if (select auth.uid()) is null then raise exception 'Authentication required' using errcode='42501'; end if;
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
 )::numeric(20,4) into result;
 return coalesce(result,0);
end;
$$;

create or replace function app_private.guard_transfer_overdraft()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
declare
 account_row public.financial_accounts%rowtype;
 posted_balance numeric(20,4);
 reserved_amount numeric(20,4);
 required_amount numeric(20,4);
begin
 if tg_table_name='interspace_transfers' and tg_op='INSERT' then
  select * into account_row from public.financial_accounts where id=new.source_account_id;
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
  and new.transaction_type in ('transfer','interspace_transfer_out') then
  select * into account_row from public.financial_accounts where id=new.financial_account_id;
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
   )::numeric(20,4) into reserved_amount;
   if new.transaction_type='interspace_transfer_out' then
    if posted_balance<reserved_amount then
     raise exception 'Available balance no longer covers all reserved interspace transfers' using errcode='23514';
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
$$;

drop trigger if exists financial_accounts_guard_expense_reservation on public.financial_accounts;
drop function if exists app_private.guard_expense_reservation_account();
drop function if exists public.cancel_business_expense(uuid);
drop function if exists public.pay_business_expense(uuid,uuid,numeric,uuid);
drop function if exists public.create_business_expense(uuid,uuid,text,text,text,text,numeric,text,text,uuid,date,uuid,uuid);
drop table public.business_expense_payments;
drop table public.business_expenses;
drop table public.business_suppliers;

commit;
