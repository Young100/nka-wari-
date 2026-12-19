
create index transactions_activity_workspace_fk_idx on public.transactions(activity_id, workspace_id);
create index transactions_workspace_type_fk_idx on public.transactions(workspace_id, workspace_type);
create index transactions_created_by_fk_idx on public.transactions(created_by);
create index transactions_validated_by_fk_idx on public.transactions(validated_by);
create index transactions_related_fk_idx on public.transactions(related_transaction_id) where related_transaction_id is not null;

alter table public.transactions
  add column correction_reason text null;
alter table public.transactions
  drop constraint transactions_type_check;
alter table public.transactions
  add constraint transactions_type_check check (transaction_type in (
    'income','expense','transfer','deposit','withdrawal',
    'opening_balance','adjustment','reversal'
  ));
alter table public.transactions
  add constraint transactions_correction_reason_check check (
    (transaction_type = 'reversal' and correction_reason is not null
      and char_length(btrim(correction_reason)) between 3 and 1000
      and reversal_of_transaction_id is not null)
    or (transaction_type <> 'reversal' and correction_reason is null)
  );

create unique index transactions_one_reversal_per_original_uidx
  on public.transactions(reversal_of_transaction_id)
  where reversal_of_transaction_id is not null;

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
  entry_count integer := 0;
begin
  if actor_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  select * into tx
  from public.transactions
  where id = target_transaction_id
  for update;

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
    select * into original_tx
    from public.transactions
    where id = tx.reversal_of_transaction_id
    for update;

    if not found or original_tx.status <> 'validated' then
      raise exception 'Only a validated transaction can be reversed' using errcode = '23514';
    end if;
    if original_tx.workspace_id <> tx.workspace_id
       or original_tx.activity_id is distinct from tx.activity_id then
      raise exception 'Reversal must remain in the original workspace and activity' using errcode = '23514';
    end if;
    if exists (
      select 1 from public.transaction_entries
      where transaction_id = tx.id
    ) then
      raise exception 'Reversal entries already exist' using errcode = '23505';
    end if;

    insert into public.transaction_entries
      (transaction_id, financial_account_id, amount, currency, entry_role, reversal_of_entry_id)
    select tx.id, original_entry.financial_account_id, -original_entry.amount,
           original_entry.currency, 'reversal', original_entry.id
    from public.transaction_entries original_entry
    where original_entry.transaction_id = original_tx.id;

    get diagnostics entry_count = row_count;
    if entry_count = 0 then
      raise exception 'Original transaction has no ledger entries' using errcode = '23514';
    end if;

  elsif tx.transaction_type = 'transfer' then
    if tx.transfer_status <> 'completed' then
      raise exception 'A transfer must be confirmed as completed before posting' using errcode = '23514';
    end if;
    select * into source_account from public.financial_accounts
      where id = tx.financial_account_id for update;
    select * into destination_account from public.financial_accounts
      where id = tx.destination_account_id for update;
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
  else
    select * into source_account from public.financial_accounts
      where id = tx.financial_account_id for update;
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
  set status = 'validated',
      validated_by = actor_id,
      validated_at = now(),
      updated_at = now()
  where id = tx.id;
  perform set_config('app_private.validating_transaction', 'off', true);

  return jsonb_build_object('transaction_id', tx.id, 'status', 'validated', 'entries_created', entry_count);
exception
  when others then
    perform set_config('app_private.validating_transaction', 'off', true);
    raise;
end;
$function$;

create or replace function app_private.reverse_transaction(
  target_transaction_id uuid,
  target_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  actor_id uuid := (select auth.uid());
  original_tx public.transactions%rowtype;
  reversal_id uuid;
  result jsonb;
begin
  if actor_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if target_reason is null or char_length(btrim(target_reason)) not between 3 and 1000 then
    raise exception 'A correction reason between 3 and 1000 characters is required' using errcode = '23514';
  end if;

  select * into original_tx
  from public.transactions
  where id = target_transaction_id
  for update;

  if not found or original_tx.status <> 'validated' then
    raise exception 'Only a validated transaction can be reversed' using errcode = '23514';
  end if;
  if not app_private.has_permission('transactions.reverse', original_tx.workspace_id, original_tx.activity_id) then
    raise exception 'Missing transactions.reverse permission' using errcode = '42501';
  end if;
  if exists (select 1 from public.transactions where reversal_of_transaction_id = original_tx.id) then
    raise exception 'This transaction has already been reversed' using errcode = '23505';
  end if;

  insert into public.transactions (
    workspace_id, workspace_type, activity_id, transaction_type, status,
    amount, currency, financial_account_id, description, transaction_date,
    reversal_of_transaction_id, correction_reason, created_by
  ) values (
    original_tx.workspace_id, original_tx.workspace_type, original_tx.activity_id,
    'reversal', 'draft', original_tx.amount, original_tx.currency,
    original_tx.financial_account_id,
    'Contrepassation de la transaction ' || original_tx.id::text,
    now(), original_tx.id, btrim(target_reason), actor_id
  )
  returning id into reversal_id;

  result := app_private.validate_transaction(reversal_id);
  return result || jsonb_build_object('reversal_of_transaction_id', original_tx.id);
end;
$function$;

revoke all on function app_private.validate_transaction(uuid) from public, anon;
grant execute on function app_private.validate_transaction(uuid) to authenticated, service_role;
revoke all on function app_private.reverse_transaction(uuid,text) from public, anon;
grant execute on function app_private.reverse_transaction(uuid,text) to authenticated, service_role;
