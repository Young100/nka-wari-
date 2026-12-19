
create or replace function app_private.get_account_balance(target_account_id uuid)
returns numeric(20,4)
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  account_row public.financial_accounts%rowtype;
  result numeric(20,4);
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  select * into account_row from public.financial_accounts where id = target_account_id;
  if not found or not app_private.has_permission('accounts.read', account_row.workspace_id, account_row.activity_id) then
    raise exception 'Account not accessible' using errcode = '42501';
  end if;
  select coalesce(sum(te.amount), 0)::numeric(20,4)
    into result
  from public.transaction_entries te
  join public.transactions t on t.id = te.transaction_id
  where te.financial_account_id = target_account_id
    and t.status = 'validated';
  return result;
end;
$function$;

create or replace view public.account_balances
with (security_invoker = true)
as
select
  fa.id as financial_account_id,
  fa.workspace_id,
  fa.activity_id,
  fa.currency,
  app_private.get_account_balance(fa.id)::numeric(20,4) as balance
from public.financial_accounts fa;

revoke all on function app_private.get_account_balance(uuid) from public, anon;
grant execute on function app_private.get_account_balance(uuid) to authenticated, service_role;
