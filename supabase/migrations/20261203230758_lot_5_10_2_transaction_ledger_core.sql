
create table public.transactions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  workspace_type text not null,
  activity_id uuid null,
  transaction_type text not null,
  status text not null default 'draft',
  amount numeric(20,4) not null,
  currency text not null,
  financial_account_id uuid null,
  destination_account_id uuid null,
  category_id uuid null,
  subcategory_id uuid null,
  description text null,
  reference text null,
  transaction_date timestamptz not null default now(),
  transfer_mode text null,
  transfer_status text null,
  amount_received numeric(20,4) null,
  destination_currency text null,
  exchange_rate numeric(24,10) null,
  fee_amount numeric(20,4) not null default 0,
  fee_currency text null,
  adjustment_direction text null,
  related_transaction_id uuid null,
  reversal_of_transaction_id uuid null,
  requires_second_approval boolean not null default false,
  idempotency_key text null,
  created_by uuid not null,
  validated_by uuid null,
  validated_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint transactions_workspace_fk foreign key (workspace_id, workspace_type)
    references public.workspaces(id, type) on delete restrict,
  constraint transactions_activity_fk foreign key (activity_id, workspace_id)
    references public.business_activities(id, workspace_id) on delete restrict,
  constraint transactions_account_fk foreign key (financial_account_id)
    references public.financial_accounts(id) on delete restrict,
  constraint transactions_destination_account_fk foreign key (destination_account_id)
    references public.financial_accounts(id) on delete restrict,
  constraint transactions_created_by_fk foreign key (created_by)
    references auth.users(id) on delete restrict,
  constraint transactions_validated_by_fk foreign key (validated_by)
    references auth.users(id) on delete restrict,
  constraint transactions_related_fk foreign key (related_transaction_id)
    references public.transactions(id) on delete restrict,
  constraint transactions_reversal_fk foreign key (reversal_of_transaction_id)
    references public.transactions(id) on delete restrict,
  constraint transactions_scope_check check (
    (workspace_type = 'personal' and activity_id is null)
    or (workspace_type = 'business' and activity_id is not null)
  ),
  constraint transactions_type_check check (transaction_type in (
    'income','expense','transfer','deposit','withdrawal',
    'opening_balance','adjustment'
  )),
  constraint transactions_status_check check (status in ('draft','pending','validated','cancelled')),
  constraint transactions_amount_check check (amount > 0),
  constraint transactions_currency_check check (currency ~ '^[A-Z]{3}$'),
  constraint transactions_fee_check check (fee_amount >= 0),
  constraint transactions_received_check check (amount_received is null or amount_received > 0),
  constraint transactions_destination_currency_check check (
    destination_currency is null or destination_currency ~ '^[A-Z]{3}$'
  ),
  constraint transactions_fee_currency_check check (
    fee_currency is null or fee_currency ~ '^[A-Z]{3}$'
  ),
  constraint transactions_exchange_rate_check check (exchange_rate is null or exchange_rate > 0),
  constraint transactions_transfer_fields_check check (
    (transaction_type = 'transfer'
      and financial_account_id is not null
      and destination_account_id is not null
      and financial_account_id <> destination_account_id
      and transfer_mode in ('manual','provider_integration')
      and transfer_status in ('draft','processing','completed','failed','disputed','cancelled')
      and amount_received is not null
      and destination_currency is not null
      and fee_currency is not null)
    or
    (transaction_type <> 'transfer'
      and destination_account_id is null
      and transfer_mode is null
      and transfer_status is null
      and amount_received is null
      and destination_currency is null
      and exchange_rate is null
      and fee_amount = 0
      and fee_currency is null)
  ),
  constraint transactions_adjustment_direction_check check (
    (transaction_type = 'adjustment' and adjustment_direction in ('inflow','outflow'))
    or (transaction_type <> 'adjustment' and adjustment_direction is null)
  ),
  constraint transactions_validation_metadata_check check (
    (status = 'validated' and validated_by is not null and validated_at is not null)
    or (status <> 'validated' and validated_by is null and validated_at is null)
  ),
  constraint transactions_idempotency_key_length check (
    idempotency_key is null or char_length(idempotency_key) between 8 and 200
  ),
  constraint transactions_description_length check (
    description is null or char_length(description) <= 2000
  )
);

create unique index transactions_workspace_idempotency_uidx
  on public.transactions(workspace_id, idempotency_key)
  where idempotency_key is not null;
create index transactions_workspace_date_idx
  on public.transactions(workspace_id, transaction_date desc, id desc);
create index transactions_activity_date_idx
  on public.transactions(activity_id, transaction_date desc, id desc)
  where activity_id is not null;
create index transactions_account_date_idx
  on public.transactions(financial_account_id, transaction_date desc)
  where financial_account_id is not null;
create index transactions_destination_account_idx
  on public.transactions(destination_account_id)
  where destination_account_id is not null;
create index transactions_status_transfer_idx
  on public.transactions(status, transfer_status)
  where transaction_type = 'transfer';
create index transactions_reversal_idx
  on public.transactions(reversal_of_transaction_id)
  where reversal_of_transaction_id is not null;

create table public.transaction_entries (
  id uuid primary key default gen_random_uuid(),
  transaction_id uuid not null,
  financial_account_id uuid not null,
  amount numeric(20,4) not null,
  currency text not null,
  entry_role text not null,
  reversal_of_entry_id uuid null,
  created_at timestamptz not null default now(),
  constraint transaction_entries_transaction_fk foreign key (transaction_id)
    references public.transactions(id) on delete restrict,
  constraint transaction_entries_account_fk foreign key (financial_account_id)
    references public.financial_accounts(id) on delete restrict,
  constraint transaction_entries_reversal_fk foreign key (reversal_of_entry_id)
    references public.transaction_entries(id) on delete restrict,
  constraint transaction_entries_amount_check check (amount <> 0),
  constraint transaction_entries_currency_check check (currency ~ '^[A-Z]{3}$'),
  constraint transaction_entries_role_check check (entry_role in (
    'income','expense','transfer_out','transfer_in','deposit','withdrawal',
    'opening_balance','adjustment','reversal'
  )),
  constraint transaction_entries_transaction_account_role_unique
    unique (transaction_id, financial_account_id, entry_role)
);
create index transaction_entries_account_created_idx
  on public.transaction_entries(financial_account_id, created_at desc);
create index transaction_entries_transaction_idx
  on public.transaction_entries(transaction_id);
create index transaction_entries_reversal_idx
  on public.transaction_entries(reversal_of_entry_id)
  where reversal_of_entry_id is not null;

alter table public.transactions enable row level security;
alter table public.transaction_entries enable row level security;

revoke all privileges on public.transactions, public.transaction_entries from public, anon, authenticated;
grant select, insert, update on public.transactions to authenticated;
grant select on public.transaction_entries to authenticated;
grant all privileges on public.transactions, public.transaction_entries to service_role;

create policy transactions_select_authorized
  on public.transactions for select to authenticated
  using (app_private.has_permission('transactions.read', workspace_id, activity_id));

create policy transactions_insert_authorized
  on public.transactions for insert to authenticated
  with check (app_private.has_permission('transactions.create', workspace_id, activity_id));

create policy transactions_update_draft_authorized
  on public.transactions for update to authenticated
  using (
    status in ('draft','pending')
    and app_private.has_permission('transactions.update_draft', workspace_id, activity_id)
  )
  with check (
    status in ('draft','pending','cancelled')
    and app_private.has_permission('transactions.update_draft', workspace_id, activity_id)
  );

create policy transaction_entries_select_authorized
  on public.transaction_entries for select to authenticated
  using (
    exists (
      select 1 from public.transactions t
      where t.id = transaction_entries.transaction_id
        and app_private.has_permission('transactions.read', t.workspace_id, t.activity_id)
    )
  );

create or replace function app_private.guard_transaction_write()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  actor_id uuid := (select auth.uid());
begin
  if tg_op = 'INSERT' then
    if actor_id is null then
      raise exception 'Authentication required' using errcode = '42501';
    end if;
    if new.status <> 'draft' then
      raise exception 'Transactions must be created as drafts' using errcode = '23514';
    end if;
    if not app_private.has_permission('transactions.create', new.workspace_id, new.activity_id) then
      raise exception 'Missing transactions.create permission' using errcode = '42501';
    end if;
    new.created_by := actor_id;
    new.validated_by := null;
    new.validated_at := null;
    new.created_at := now();
    new.updated_at := now();
    if new.transaction_type <> 'transfer' and new.financial_account_id is null then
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
    if new.status = 'validated' and current_setting('app_private.validating_transaction', true) is distinct from 'on' then
      raise exception 'Use the transaction validation function' using errcode = '42501';
    end if;
    if not app_private.has_permission('transactions.update_draft', old.workspace_id, old.activity_id) then
      raise exception 'Missing transactions.update_draft permission' using errcode = '42501';
    end if;
    new.updated_at := now();
    return new;
  end if;
  return new;
end;
$function$;

create trigger transactions_guard_before_write
before insert or update on public.transactions
for each row execute function app_private.guard_transaction_write();

create or replace function app_private.prevent_transaction_entry_mutation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  raise exception 'Ledger entries are immutable; create a reversal transaction' using errcode = '55000';
end;
$function$;

create trigger transaction_entries_immutable
before update or delete on public.transaction_entries
for each row execute function app_private.prevent_transaction_entry_mutation();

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

  if not app_private.has_permission('transactions.validate', tx.workspace_id, tx.activity_id) then
    raise exception 'Missing transactions.validate permission' using errcode = '42501';
  end if;

  if tx.status not in ('draft','pending') then
    raise exception 'Only draft or pending transactions can be validated' using errcode = '55000';
  end if;

  if tx.requires_second_approval and tx.created_by = actor_id then
    raise exception 'The creator cannot validate this transaction' using errcode = '42501';
  end if;

  if tx.transaction_type = 'transfer' then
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

revoke all on function app_private.validate_transaction(uuid) from public, anon;
grant execute on function app_private.validate_transaction(uuid) to authenticated, service_role;
revoke all on function app_private.guard_transaction_write() from public, anon, authenticated;
revoke all on function app_private.prevent_transaction_entry_mutation() from public, anon, authenticated;

create or replace function app_private.guard_financial_account_closure_balance()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  current_balance numeric(20,4);
begin
  if old.status <> 'closed' and new.status = 'closed' then
    select coalesce(sum(te.amount), 0)
      into current_balance
    from public.transaction_entries te
    join public.transactions t on t.id = te.transaction_id
    where te.financial_account_id = old.id
      and t.status = 'validated';

    if current_balance <> 0 then
      raise exception 'Account balance must be zero before closure' using errcode = '23514';
    end if;

    if exists (
      select 1 from public.transactions t
      where t.status in ('pending')
        and (t.financial_account_id = old.id or t.destination_account_id = old.id)
    ) or exists (
      select 1 from public.transactions t
      where t.transaction_type = 'transfer'
        and t.transfer_status in ('processing','disputed')
        and (t.financial_account_id = old.id or t.destination_account_id = old.id)
    ) then
      raise exception 'Account has pending transactions or an in-progress transfer' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$function$;

create trigger financial_accounts_validate_closure_balance
before update on public.financial_accounts
for each row execute function app_private.guard_financial_account_closure_balance();

revoke all on function app_private.guard_financial_account_closure_balance() from public, anon, authenticated;
