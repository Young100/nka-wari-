
alter table public.financial_overdraft_settings
 drop constraint financial_overdraft_settings_scope_check;
create index financial_overdraft_settings_activity_fk_idx
 on public.financial_overdraft_settings(activity_id,workspace_id);
create index financial_overdraft_settings_updated_by_idx
 on public.financial_overdraft_settings(updated_by);

create or replace function app_private.guard_transfer_overdraft()
returns trigger language plpgsql security definer set search_path=''
as $function$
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
   posted_balance:=app_private.get_account_balance(account_row.id);
   reserved_amount:=app_private.get_account_reserved_outgoing(account_row.id);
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
   posted_balance:=app_private.get_account_balance(account_row.id);
   reserved_amount:=app_private.get_account_reserved_outgoing(account_row.id);
   if new.transaction_type='interspace_transfer_out' then
    -- The pending request already reserves its source amount and fee.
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
$function$;
