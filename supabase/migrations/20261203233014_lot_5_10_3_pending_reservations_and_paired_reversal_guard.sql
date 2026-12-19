
create or replace view public.account_available_balances with (security_invoker=true) as
select
 fa.id as financial_account_id,fa.workspace_id,fa.activity_id,fa.currency,
 app_private.get_account_balance(fa.id)::numeric(20,4) as posted_balance,
 (
  coalesce((select sum(it.source_amount+it.fee_amount)
   from public.interspace_transfers it
   where it.source_account_id=fa.id and it.status='pending_acceptance' and it.expires_at>now()),0)
  +
  coalesce((select sum(
    case when t.transaction_type='transfer' then t.amount+t.fee_amount else t.amount end
   )
   from public.transactions t
   where t.financial_account_id=fa.id and t.status='pending'
    and (t.transaction_type in ('expense','withdrawal')
      or (t.transaction_type='transfer' and t.transfer_status in ('processing','completed')))),0)
 )::numeric(20,4) as reserved_outgoing,
 (
  app_private.get_account_balance(fa.id)
  -
  coalesce((select sum(it.source_amount+it.fee_amount)
   from public.interspace_transfers it
   where it.source_account_id=fa.id and it.status='pending_acceptance' and it.expires_at>now()),0)
  -
  coalesce((select sum(
    case when t.transaction_type='transfer' then t.amount+t.fee_amount else t.amount end
   )
   from public.transactions t
   where t.financial_account_id=fa.id and t.status='pending'
    and (t.transaction_type in ('expense','withdrawal')
      or (t.transaction_type='transfer' and t.transfer_status in ('processing','completed')))),0)
 )::numeric(20,4) as available_balance
from public.financial_accounts fa;

create or replace function app_private.reverse_transaction(target_transaction_id uuid,target_reason text)
returns jsonb language plpgsql security definer set search_path=''
as $function$
declare
 actor_id uuid := (select auth.uid());
 original_tx public.transactions%rowtype;
 reversal_id uuid;
 result jsonb;
begin
 if actor_id is null then raise exception 'Authentication required' using errcode='42501'; end if;
 if target_reason is null or char_length(btrim(target_reason)) not between 3 and 1000 then
  raise exception 'A correction reason between 3 and 1000 characters is required' using errcode='23514'; end if;
 select * into original_tx from public.transactions where id=target_transaction_id for update;
 if not found or original_tx.status<>'validated' then
  raise exception 'Only a validated transaction can be reversed' using errcode='23514'; end if;
 if original_tx.transaction_type in ('interspace_transfer_out','interspace_transfer_in') then
  raise exception 'Interspace transfers must be reversed as a paired operation' using errcode='23514'; end if;
 if not app_private.has_permission('transactions.reverse',original_tx.workspace_id,original_tx.activity_id) then
  raise exception 'Missing transactions.reverse permission' using errcode='42501'; end if;
 if exists(select 1 from public.transactions where reversal_of_transaction_id=original_tx.id) then
  raise exception 'This transaction has already been reversed' using errcode='23505'; end if;
 perform set_config('app_private.internal_transaction_write','on',true);
 insert into public.transactions(
  workspace_id,workspace_type,activity_id,transaction_type,status,amount,currency,
  financial_account_id,description,transaction_date,reversal_of_transaction_id,correction_reason,created_by
 ) values (
  original_tx.workspace_id,original_tx.workspace_type,original_tx.activity_id,'reversal','draft',
  original_tx.amount,original_tx.currency,original_tx.financial_account_id,
  'Contrepassation de la transaction '||original_tx.id::text,now(),original_tx.id,btrim(target_reason),actor_id
 ) returning id into reversal_id;
 perform set_config('app_private.internal_transaction_write','off',true);
 result:=app_private.validate_transaction(reversal_id);
 return result||jsonb_build_object('reversal_of_transaction_id',original_tx.id);
exception when others then
 perform set_config('app_private.internal_transaction_write','off',true);
 raise;
end;
$function$;
