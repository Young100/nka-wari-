
create or replace function app_private.get_account_reserved_outgoing(target_account_id uuid)
returns numeric
language plpgsql stable security definer set search_path=''
as $function$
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
$function$;

create or replace view public.account_available_balances with (security_invoker=true) as
select
 fa.id as financial_account_id,
 fa.workspace_id,
 fa.activity_id,
 fa.currency,
 app_private.get_account_balance(fa.id)::numeric(20,4) as posted_balance,
 app_private.get_account_reserved_outgoing(fa.id)::numeric(20,4) as reserved_outgoing,
 (app_private.get_account_balance(fa.id)-app_private.get_account_reserved_outgoing(fa.id))::numeric(20,4) as available_balance
from public.financial_accounts fa;

revoke all on function app_private.get_account_reserved_outgoing(uuid) from public,anon;
grant execute on function app_private.get_account_reserved_outgoing(uuid) to authenticated,service_role;
