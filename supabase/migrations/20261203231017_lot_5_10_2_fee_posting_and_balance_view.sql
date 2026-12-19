
create or replace function app_private.guard_transaction_write()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  actor_id uuid := (select auth.uid());
  internal_write boolean := current_setting('app_private.internal_transaction_write', true) = 'on';
  validating boolean := current_setting('app_private.validating_transaction', true) = 'on';
begin
  if tg_op = 'INSERT' then
    if actor_id is null then
      raise exception 'Authentication required' using errcode = '42501';
    end if;
    if new.status <> 'draft' then
      raise exception 'Transactions must be created as drafts' using errcode = '23514';
    end if;
    if not (
      app_private.has_permission('transactions.create', new.workspace_id, new.activity_id)
      or (internal_write and app_private.has_permission('transactions.validate', new.workspace_id, new.activity_id))
    ) then
      raise exception 'Missing transactions.create permission' using errcode = '42501';
    end if;
    new.created_by := actor_id;
    new.validated_by := null;
    new.validated_at := null;
    new.created_at := now();
    new.updated_at := now();
    if new.transaction_type not in ('transfer','reversal') and new.financial_account_id is null then
      raise exception 'A financial account is required' using errcode = '23514';
    end if;
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if old.status = 'validated' or old.status = 'cancelled' then
      raise exception 'Validated or cancelled transactions are immutable' using errcode = '55000';
    end if;
    if new.id <> old.id
       or new.workspace_id <> old.workspace_id
       or new.workspace_type <> old.workspace_type
       or new.activity_id is distinct from old.activity_id
       or new.created_by <> old.created_by
       or new.created_at <> old.created_at then
      raise exception 'Transaction identity and scope are immutable' using errcode = '55000';
    end if;
    if new.status = 'validated' then
      if not validating then
        raise exception 'Use the transaction validation function' using errcode = '42501';
      end if;
      if old.transaction_type = 'reversal' then
        if not app_private.has_permission('transactions.reverse', old.workspace_id, old.activity_id) then
          raise exception 'Missing transactions.reverse permission' using errcode = '42501';
        end if;
      elsif not app_private.has_permission('transactions.validate', old.workspace_id, old.activity_id) then
        raise exception 'Missing transactions.validate permission' using errcode = '42501';
      end if;
    elsif not app_private.has_permission('transactions.update_draft', old.workspace_id, old.activity_id) then
      raise exception 'Missing transactions.update_draft permission' using errcode = '42501';
    end if;
    new.updated_at := now();
    return new;
  end if;
  return new;
end;
$function$;

create or replace function app_private.validate_transaction(target_transaction_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  actor_id uuid := (select auth.uid());
  tx public.transactions%rowtype;
  source_account public.financial_accounts%rowtype;
  destination_account public.financial_accounts%rowtype;
  original_tx public.transactions%rowtype;
  fee_transaction_id uuid;
  entry_count integer := 0;
begin
  if actor_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  select * into tx from public.transactions where id = target_transaction_id for update;
  if not found then
    raise exception 'Transaction not found' using errcode = 'P0002';
  end if;

  if tx.transaction_type = 'reversal' then
    if not app_private.has_permission('transactions.reverse', tx.workspace_id, tx.activity_id) then
      raise exception 'Missing transactions.reverse permission' using errcode = '42501';
    end if;
  elsif not app_private.has_permission('transactions.validate', tx.workspace_id, tx.activity_id) then
    raise exception 'Missing transactions.validate permission' using errcode = '42501';
  end if;

  if tx.status not in ('draft','pending') then
    raise exception 'Only draft or pending transactions can be validated' using errcode = '55000';
  end if;
  if tx.requires_second_approval and tx.created_by = actor_id then
    raise exception 'The creator cannot validate this transaction' using errcode = '42501';
  end if;

  if tx.transaction_type = 'reversal' then
    select * into original_tx from public.transactions
    where id = tx.reversal_of_transaction_id for update;
    if not found or original_tx.status <> 'validated' then
      raise exception 'Only a validated transaction can be reversed' using errcode = '23514';
    end if;
    if original_tx.workspace_id <> tx.workspace_id
       or original_tx.activity_id is distinct from tx.activity_id then
      raise exception 'Reversal must remain in the original workspace and activity' using errcode = '23514';
    end if;
    if exists (select 1 from public.transaction_entries where transaction_id = tx.id) then
      raise exception 'Reversal entries already exist' using errcode = '23505';
    end if;
    insert into public.transaction_entries
      (transaction_id, financial_account_id, amount, currency, entry_role, reversal_of_entry_id)
    select tx.id, e.financial_account_id, -e.amount, e.currency, 'reversal', e.id
    from public.transaction_entries e
    where e.transaction_id = original_tx.id;
    get diagnostics entry_count = row_count;
    if entry_count = 0 then
      raise exception 'Original transaction has no ledger entries' using errcode = '23514';
    end if;

  elsif tx.transaction_type = 'transfer' then
    if tx.transfer_status <> 'completed' then
      raise exception 'A transfer must be confirmed as completed before posting' using errcode = '23514';
    end if;
    select * into source_account from public.financial_accounts where id = tx.financial_account_id for update;
    select * into destination_account from public.financial_accounts where id = tx.destination_account_id for update;
    if source_account.id is null or destination_account.id is null then
      raise exception 'Transfer account not found' using errcode = '23503';
    end if;
    if source_account.workspace_id <> tx.workspace_id
       or destination_account.workspace_id <> tx.workspace_id
       or source_account.activity_id is distinct from tx.activity_id
       or destination_account.activity_id is distinct from tx.activity_id then
      raise exception 'Transfer accounts must belong to the same workspace and activity' using errcode = '23514';
    end if;
    if source_account.status <> 'active' or destination_account.status <> 'active' then
      raise exception 'Both transfer accounts must be active' using errcode = '23514';
    end if;
    if source_account.currency <> tx.currency
       or destination_account.currency <> tx.destination_currency then
      raise exception 'Transfer currencies do not match their accounts' using errcode = '23514';
    end if;
    if tx.fee_amount > 0 and tx.fee_currency <> source_account.currency then
      raise exception 'Transfer fee currency must match the source account currency' using errcode = '23514';
    end if;
    if tx.currency = tx.destination_currency then
      if tx.exchange_rate is not null then
        raise exception 'Exchange rate must be null for same-currency transfers' using errcode = '23514';
      end if;
    elsif tx.exchange_rate is null then
      raise exception 'Exchange rate is required for cross-currency transfers' using errcode = '23514';
    end if;

    insert into public.transaction_entries
      (transaction_id, financial_account_id, amount, currency, entry_role)
    values
      (tx.id, source_account.id, -tx.amount, source_account.currency, 'transfer_out'),
      (tx.id, destination_account.id, tx.amount_received, destination_account.currency, 'transfer_in');
    entry_count := 2;

    if tx.fee_amount > 0 then
      perform set_config('app_private.internal_transaction_write', 'on', true);
      insert into public.transactions (
        workspace_id, workspace_type, activity_id, transaction_type, status,
        amount, currency, financial_account_id, description, transaction_date,
        related_transaction_id, created_by
      ) values (
        tx.workspace_id, tx.workspace_type, tx.activity_id, 'expense', 'draft',
        tx.fee_amount, tx.fee_currency, source_account.id,
        'Frais liés au transfert ' || tx.id::text, tx.transaction_date,
        tx.id, actor_id
      ) returning id into fee_transaction_id;
      perform set_config('app_private.internal_transaction_write', 'off', true);

      insert into public.transaction_entries
        (transaction_id, financial_account_id, amount, currency, entry_role)
      values
        (fee_transaction_id, source_account.id, -tx.fee_amount, source_account.currency, 'expense');

      perform set_config('app_private.validating_transaction', 'on', true);
      update public.transactions
      set status = 'validated', validated_by = actor_id, validated_at = now()
      where id = fee_transaction_id;
      perform set_config('app_private.validating_transaction', 'off', true);
      entry_count := 3;
    end if;

  else
    select * into source_account from public.financial_accounts where id = tx.financial_account_id for update;
    if source_account.id is null then
      raise exception 'Financial account not found' using errcode = '23503';
    end if;
    if source_account.workspace_id <> tx.workspace_id
       or source_account.activity_id is distinct from tx.activity_id then
      raise exception 'Account must belong to the transaction workspace and activity' using errcode = '23514';
    end if;
    if source_account.status <> 'active' then
      raise exception 'Financial account must be active' using errcode = '23514';
    end if;
    if source_account.currency <> tx.currency then
      raise exception 'Transaction currency does not match account currency' using errcode = '23514';
    end if;

    if tx.transaction_type in ('income','deposit') then
      insert into public.transaction_entries
        (transaction_id, financial_account_id, amount, currency, entry_role)
      values (tx.id, source_account.id, tx.amount, source_account.currency, tx.transaction_type);
    elsif tx.transaction_type in ('expense','withdrawal') then
      insert into public.transaction_entries
        (transaction_id, financial_account_id, amount, currency, entry_role)
      values (tx.id, source_account.id, -tx.amount, source_account.currency, tx.transaction_type);
    elsif tx.transaction_type = 'opening_balance' then
      insert into public.transaction_entries
        (transaction_id, financial_account_id, amount, currency, entry_role)
      values (tx.id, source_account.id, tx.amount, source_account.currency, 'opening_balance');
    elsif tx.transaction_type = 'adjustment' then
      insert into public.transaction_entries
        (transaction_id, financial_account_id, amount, currency, entry_role)
      values (
        tx.id, source_account.id,
        case when tx.adjustment_direction = 'inflow' then tx.amount else -tx.amount end,
        source_account.currency, 'adjustment'
      );
    else
      raise exception 'Unsupported transaction type' using errcode = '23514';
    end if;
    entry_count := 1;
  end if;

  perform set_config('app_private.validating_transaction', 'on', true);
  update public.transactions
  set status = 'validated', validated_by = actor_id, validated_at = now(), updated_at = now()
  where id = tx.id;
  perform set_config('app_private.validating_transaction', 'off', true);

  return jsonb_build_object('transaction_id', tx.id, 'status', 'validated', 'entries_created', entry_count,
    'fee_transaction_id', fee_transaction_id);
exception
  when others then
    perform set_config('app_private.validating_transaction', 'off', true);
    perform set_config('app_private.internal_transaction_write', 'off', true);
    raise;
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
  coalesce(sum(te.amount), 0)::numeric(20,4) as balance
from public.financial_accounts fa
left join public.transaction_entries te on te.financial_account_id = fa.id
left join public.transactions t on t.id = te.transaction_id and t.status = 'validated'
where te.id is null or t.id is not null
group by fa.id, fa.workspace_id, fa.activity_id, fa.currency;

revoke all on public.account_balances from public, anon, authenticated;
grant select on public.account_balances to authenticated;
