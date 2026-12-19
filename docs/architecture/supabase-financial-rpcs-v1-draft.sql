-- Nka Wari — RPC financières atomiques v1
-- STATUS: IMPLEMENTATION DRAFT ONLY. DO NOT RUN AGAINST ANY DATABASE.
-- Depends on supabase-core-ddl-v3-draft.sql.
-- No PostgreSQL parser, database, Supabase project or integration test has
-- validated this file. Review and test on an isolated non-production project
-- before considering any migration.

begin;

-- ---------------------------------------------------------------------------
-- 1. Private helper: authorize the current actor to mutate a financial account.
-- ---------------------------------------------------------------------------

create or replace function public.can_write_financial_account(
  p_account_id uuid
) returns boolean
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select exists (
    select 1
    from public.financial_accounts fa
    where fa.id = p_account_id
      and (
        (
          fa.personal_space_id is not null
          and exists (
            select 1
            from public.personal_spaces ps
            where ps.id = fa.personal_space_id
              and ps.owner_user_id = auth.uid()
          )
        )
        or
        (
          fa.business_space_id is not null
          and public.has_business_space_permission(fa.business_space_id, 'ledger.write')
        )
      )
  );
$$;

revoke all on function public.can_write_financial_account(uuid)
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Deferred invariant: every transfer has exactly two matching journal legs.
-- ---------------------------------------------------------------------------

create or replace function public.assert_transfer_has_two_legs()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_transfer_id uuid;
  v_owner_user_id uuid;
  v_actor_user_id uuid;
  v_source_account_id uuid;
  v_target_account_id uuid;
  v_amount numeric(18,2);
  v_currency text;
  v_label text;
  v_occurred_at timestamptz;
  v_total integer;
  v_debits integer;
  v_credits integer;
begin
  if tg_table_name = 'transfers' then
    v_transfer_id := new.id;
  else
    v_transfer_id := new.transfer_id;
  end if;

  if v_transfer_id is null then
    return null;
  end if;

  select
    tr.owner_user_id,
    tr.created_by_user_id,
    tr.source_account_id,
    tr.target_account_id,
    tr.amount,
    tr.currency,
    tr.label,
    tr.occurred_at
  into
    v_owner_user_id,
    v_actor_user_id,
    v_source_account_id,
    v_target_account_id,
    v_amount,
    v_currency,
    v_label,
    v_occurred_at
  from public.transfers tr
  where tr.id = v_transfer_id;

  if not found then
    raise exception 'Transfer parent does not exist.'
      using errcode = '23503';
  end if;

  select
    count(*)::integer,
    (count(*) filter (
      where tx.direction = 'DEBIT'
        and tx.account_id = v_source_account_id
        and tx.amount = v_amount
        and tx.currency = v_currency
        and tx.owner_user_id = v_owner_user_id
        and tx.created_by_user_id = v_actor_user_id
        and tx.label = v_label
        and tx.occurred_at = v_occurred_at
    ))::integer,
    (count(*) filter (
      where tx.direction = 'CREDIT'
        and tx.account_id = v_target_account_id
        and tx.amount = v_amount
        and tx.currency = v_currency
        and tx.owner_user_id = v_owner_user_id
        and tx.created_by_user_id = v_actor_user_id
        and tx.label = v_label
        and tx.occurred_at = v_occurred_at
    ))::integer
  into v_total, v_debits, v_credits
  from public.transactions tx
  where tx.transfer_id = v_transfer_id
    and tx.entry_kind = 'TRANSFER';

  if v_total <> 2 or v_debits <> 1 or v_credits <> 1 then
    raise exception 'A transfer must have exactly one matching DEBIT and one matching CREDIT journal leg.'
      using errcode = '23514';
  end if;

  return null;
end;
$$;

revoke all on function public.assert_transfer_has_two_legs()
  from public, anon, authenticated;

create constraint trigger trg_transfer_two_legs_from_transfer
after insert on public.transfers
deferrable initially deferred
for each row execute function public.assert_transfer_has_two_legs();

create constraint trigger trg_transfer_two_legs_from_transaction
after insert on public.transactions
deferrable initially deferred
for each row
when (new.entry_kind = 'TRANSFER')
execute function public.assert_transfer_has_two_legs();

-- Transfers are immutable business events as well as journal entries.
create or replace function public.reject_transfer_mutation()
returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $$
begin
  raise exception 'Transfers are immutable; use a dedicated reversal operation.'
    using errcode = '55000';
end;
$$;

create trigger trg_transfers_immutable
before update or delete on public.transfers
for each row execute function public.reject_transfer_mutation();

-- ---------------------------------------------------------------------------
-- 3. Manual transaction RPC.
-- ---------------------------------------------------------------------------

create or replace function public.create_manual_transaction(
  p_account_id uuid,
  p_entry_kind text,
  p_amount numeric,
  p_currency text,
  p_category text,
  p_label text,
  p_channel text,
  p_occurred_at timestamptz,
  p_idempotency_key text
) returns uuid
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_actor uuid := auth.uid();
  v_account public.financial_accounts%rowtype;
  v_idempotency public.financial_idempotency_keys%rowtype;
  v_idempotency_id uuid;
  v_payload jsonb;
  v_transaction_id uuid;
  v_entry_kind text := upper(btrim(p_entry_kind));
  v_currency text := upper(btrim(p_currency));
  v_category text := btrim(p_category);
  v_label text := btrim(p_label);
  v_channel text := upper(btrim(p_channel));
  v_key text := btrim(p_idempotency_key);
  v_direction text;
begin
  if v_actor is null then
    raise exception 'Authentication required.' using errcode = '28000';
  end if;

  if v_entry_kind is null or v_entry_kind not in ('INCOME', 'EXPENSE') then
    raise exception 'Manual entry kind must be INCOME or EXPENSE.'
      using errcode = '22023';
  end if;
  if p_amount is null or p_amount <= 0
     or p_amount > 9999999999999999.99
     or p_amount <> round(p_amount, 2) then
    raise exception 'Amount must be positive and fit NUMERIC(18,2).'
      using errcode = '22023';
  end if;
  if v_currency is null or v_currency not in ('XOF', 'EUR', 'USD') then
    raise exception 'Unsupported currency.' using errcode = '22023';
  end if;
  if v_currency = 'XOF' and p_amount <> trunc(p_amount) then
    raise exception 'XOF amounts must be whole francs; fractional amounts are not accepted.'
      using errcode = '22023';
  end if;
  if v_category is null or length(v_category) not between 1 and 100 then
    raise exception 'Category must contain between 1 and 100 characters.'
      using errcode = '22023';
  end if;
  if v_label is null or length(v_label) not between 1 and 250 then
    raise exception 'Label must contain between 1 and 250 characters.'
      using errcode = '22023';
  end if;
  if v_channel is null or v_channel not in ('CASH', 'BANK_TRANSFER', 'MOBILE_MONEY_MANUAL', 'MANUAL', 'OTHER') then
    raise exception 'Unsupported transaction channel.' using errcode = '22023';
  end if;
  if p_occurred_at is null then
    raise exception 'Operation date is required.' using errcode = '22023';
  end if;
  if v_key is null or length(v_key) not between 8 and 128 then
    raise exception 'Idempotency key must contain between 8 and 128 characters.'
      using errcode = '22023';
  end if;

  v_payload := jsonb_build_object(
    'account_id', p_account_id,
    'entry_kind', v_entry_kind,
    'amount', p_amount::numeric(18,2),
    'currency', v_currency,
    'category', v_category,
    'label', v_label,
    'channel', v_channel,
    'occurred_at_epoch', extract(epoch from p_occurred_at)
  );

  insert into public.financial_idempotency_keys (
    actor_user_id, operation, idempotency_key, request_payload, status
  ) values (
    v_actor, 'MANUAL_TRANSACTION', v_key, v_payload, 'PROCESSING'
  )
  on conflict (actor_user_id, operation, idempotency_key) do nothing
  returning id into v_idempotency_id;

  if v_idempotency_id is null then
    select *
      into v_idempotency
    from public.financial_idempotency_keys
    where actor_user_id = v_actor
      and operation = 'MANUAL_TRANSACTION'
      and idempotency_key = v_key
    for update;

    if not found then
      raise exception 'Unable to resolve idempotency record; retry the request.'
        using errcode = '40001';
    end if;
    if v_idempotency.request_payload is distinct from v_payload then
      raise exception 'Idempotency key was already used with a different request.'
        using errcode = '22023';
    end if;
    if v_idempotency.status = 'COMPLETED' then
      select fa.*
        into v_account
      from public.transactions tx
      join public.financial_accounts fa on fa.id = tx.account_id
      where tx.id = v_idempotency.result_id;

      if not found or not public.can_write_financial_account(v_account.id) then
        raise exception 'Current ledger.write permission is required to replay this result.'
          using errcode = '42501';
      end if;
      return v_idempotency.result_id;
    end if;
    raise exception 'Matching operation is not completed; retry shortly.'
      using errcode = '40001';
  end if;

  select *
    into v_account
  from public.financial_accounts
  where id = p_account_id
  for update;

  if not found or v_account.is_archived then
    raise exception 'Financial account does not exist or is archived.'
      using errcode = 'P0002';
  end if;
  if v_account.currency <> v_currency then
    raise exception 'Transaction currency must match the account currency.'
      using errcode = '22023';
  end if;
  if not public.can_write_financial_account(v_account.id) then
    raise exception 'You do not have ledger.write permission for this account.'
      using errcode = '42501';
  end if;

  v_direction := case when v_entry_kind = 'INCOME' then 'CREDIT' else 'DEBIT' end;

  insert into public.transactions (
    owner_user_id,
    created_by_user_id,
    account_id,
    personal_space_id,
    business_space_id,
    activity_id,
    direction,
    entry_kind,
    amount,
    currency,
    category,
    label,
    channel,
    reference_code,
    transfer_id,
    reversal_of_id,
    idempotency_key,
    occurred_at
  ) values (
    v_account.owner_user_id,
    v_actor,
    v_account.id,
    v_account.personal_space_id,
    v_account.business_space_id,
    v_account.activity_id,
    v_direction,
    v_entry_kind,
    p_amount,
    v_currency,
    v_category,
    v_label,
    v_channel,
    'TXN-' || gen_random_uuid()::text,
    null,
    null,
    'rpc:' || gen_random_uuid()::text,
    p_occurred_at
  )
  returning id into v_transaction_id;

  update public.financial_idempotency_keys
  set status = 'COMPLETED',
      result_id = v_transaction_id,
      completed_at = now()
  where id = v_idempotency_id;

  return v_transaction_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- 4. Atomic transfer RPC.
-- ---------------------------------------------------------------------------

create or replace function public.create_transfer(
  p_source_account_id uuid,
  p_target_account_id uuid,
  p_amount numeric,
  p_currency text,
  p_label text,
  p_occurred_at timestamptz,
  p_idempotency_key text
) returns uuid
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_actor uuid := auth.uid();
  v_source public.financial_accounts%rowtype;
  v_target public.financial_accounts%rowtype;
  v_idempotency public.financial_idempotency_keys%rowtype;
  v_idempotency_id uuid;
  v_payload jsonb;
  v_transfer_id uuid;
  v_existing_source_account_id uuid;
  v_existing_target_account_id uuid;
  v_currency text := upper(btrim(p_currency));
  v_label text := btrim(p_label);
  v_key text := btrim(p_idempotency_key);
begin
  if v_actor is null then
    raise exception 'Authentication required.' using errcode = '28000';
  end if;
  if p_source_account_id is null or p_target_account_id is null
     or p_source_account_id = p_target_account_id then
    raise exception 'Source and target accounts must be distinct.'
      using errcode = '22023';
  end if;
  if p_amount is null or p_amount <= 0
     or p_amount > 9999999999999999.99
     or p_amount <> round(p_amount, 2) then
    raise exception 'Amount must be positive and fit NUMERIC(18,2).'
      using errcode = '22023';
  end if;
  if v_currency is null or v_currency not in ('XOF', 'EUR', 'USD') then
    raise exception 'Unsupported currency.' using errcode = '22023';
  end if;
  if v_currency = 'XOF' and p_amount <> trunc(p_amount) then
    raise exception 'XOF amounts must be whole francs; fractional amounts are not accepted.'
      using errcode = '22023';
  end if;
  if v_label is null or length(v_label) not between 1 and 250 then
    raise exception 'Label must contain between 1 and 250 characters.'
      using errcode = '22023';
  end if;
  if p_occurred_at is null then
    raise exception 'Operation date is required.' using errcode = '22023';
  end if;
  if v_key is null or length(v_key) not between 8 and 128 then
    raise exception 'Idempotency key must contain between 8 and 128 characters.'
      using errcode = '22023';
  end if;

  v_payload := jsonb_build_object(
    'source_account_id', p_source_account_id,
    'target_account_id', p_target_account_id,
    'amount', p_amount::numeric(18,2),
    'currency', v_currency,
    'label', v_label,
    'occurred_at_epoch', extract(epoch from p_occurred_at)
  );

  insert into public.financial_idempotency_keys (
    actor_user_id, operation, idempotency_key, request_payload, status
  ) values (
    v_actor, 'TRANSFER', v_key, v_payload, 'PROCESSING'
  )
  on conflict (actor_user_id, operation, idempotency_key) do nothing
  returning id into v_idempotency_id;

  if v_idempotency_id is null then
    select *
      into v_idempotency
    from public.financial_idempotency_keys
    where actor_user_id = v_actor
      and operation = 'TRANSFER'
      and idempotency_key = v_key
    for update;

    if not found then
      raise exception 'Unable to resolve idempotency record; retry the request.'
        using errcode = '40001';
    end if;
    if v_idempotency.request_payload is distinct from v_payload then
      raise exception 'Idempotency key was already used with a different request.'
        using errcode = '22023';
    end if;
    if v_idempotency.status = 'COMPLETED' then
      select source_account_id, target_account_id
        into v_existing_source_account_id, v_existing_target_account_id
      from public.transfers
      where id = v_idempotency.result_id;

      if not found
         or not public.can_write_financial_account(v_existing_source_account_id)
         or not public.can_write_financial_account(v_existing_target_account_id) then
        raise exception 'Current ledger.write permission on both accounts is required to replay this result.'
          using errcode = '42501';
      end if;
      return v_idempotency.result_id;
    end if;
    raise exception 'Matching operation is not completed; retry shortly.'
      using errcode = '40001';
  end if;

  -- Lock both accounts in a stable order to reduce deadlock risk.
  perform 1
  from public.financial_accounts
  where id in (p_source_account_id, p_target_account_id)
  order by id
  for update;

  select * into v_source
  from public.financial_accounts
  where id = p_source_account_id;

  select * into v_target
  from public.financial_accounts
  where id = p_target_account_id;

  if v_source.id is null or v_target.id is null
     or v_source.is_archived or v_target.is_archived then
    raise exception 'One or both financial accounts do not exist or are archived.'
      using errcode = 'P0002';
  end if;
  if v_source.owner_user_id <> v_target.owner_user_id then
    raise exception 'Transfers between different financial owners are not allowed.'
      using errcode = '42501';
  end if;
  if v_source.currency <> v_target.currency or v_source.currency <> v_currency then
    raise exception 'Both accounts and the transfer must use the same currency.'
      using errcode = '22023';
  end if;
  if not public.can_write_financial_account(v_source.id)
     or not public.can_write_financial_account(v_target.id) then
    raise exception 'ledger.write permission is required on both accounts.'
      using errcode = '42501';
  end if;

  insert into public.transfers (
    owner_user_id,
    created_by_user_id,
    source_account_id,
    target_account_id,
    amount,
    currency,
    reference_code,
    label,
    idempotency_key,
    occurred_at
  ) values (
    v_source.owner_user_id,
    v_actor,
    v_source.id,
    v_target.id,
    p_amount,
    v_currency,
    'TRF-' || gen_random_uuid()::text,
    v_label,
    'rpc:' || gen_random_uuid()::text,
    p_occurred_at
  )
  returning id into v_transfer_id;

  insert into public.transactions (
    owner_user_id, created_by_user_id, account_id,
    personal_space_id, business_space_id, activity_id,
    direction, entry_kind, amount, currency, category, label,
    channel, reference_code, transfer_id, reversal_of_id,
    idempotency_key, occurred_at
  ) values (
    v_source.owner_user_id, v_actor, v_source.id,
    v_source.personal_space_id, v_source.business_space_id, v_source.activity_id,
    'DEBIT', 'TRANSFER', p_amount, v_currency, 'TRANSFER', v_label,
    'MANUAL', null, v_transfer_id, null,
    'rpc:' || gen_random_uuid()::text, p_occurred_at
  );

  insert into public.transactions (
    owner_user_id, created_by_user_id, account_id,
    personal_space_id, business_space_id, activity_id,
    direction, entry_kind, amount, currency, category, label,
    channel, reference_code, transfer_id, reversal_of_id,
    idempotency_key, occurred_at
  ) values (
    v_target.owner_user_id, v_actor, v_target.id,
    v_target.personal_space_id, v_target.business_space_id, v_target.activity_id,
    'CREDIT', 'TRANSFER', p_amount, v_currency, 'TRANSFER', v_label,
    'MANUAL', null, v_transfer_id, null,
    'rpc:' || gen_random_uuid()::text, p_occurred_at
  );

  update public.financial_idempotency_keys
  set status = 'COMPLETED',
      result_id = v_transfer_id,
      completed_at = now()
  where id = v_idempotency_id;

  return v_transfer_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Append-only compensation RPC.
-- ---------------------------------------------------------------------------

create or replace function public.compensate_transaction(
  p_original_transaction_id uuid,
  p_reason text,
  p_idempotency_key text
) returns uuid
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_actor uuid := auth.uid();
  v_original public.transactions%rowtype;
  v_account public.financial_accounts%rowtype;
  v_idempotency public.financial_idempotency_keys%rowtype;
  v_idempotency_id uuid;
  v_payload jsonb;
  v_compensation_id uuid;
  v_reason text := btrim(p_reason);
  v_key text := btrim(p_idempotency_key);
  v_direction text;
begin
  if v_actor is null then
    raise exception 'Authentication required.' using errcode = '28000';
  end if;
  if p_original_transaction_id is null then
    raise exception 'Original transaction is required.' using errcode = '22023';
  end if;
  if v_reason is null or length(v_reason) not between 1 and 235 then
    raise exception 'Reason must contain between 1 and 235 characters.'
      using errcode = '22023';
  end if;
  if v_key is null or length(v_key) not between 8 and 128 then
    raise exception 'Idempotency key must contain between 8 and 128 characters.'
      using errcode = '22023';
  end if;

  v_payload := jsonb_build_object(
    'original_transaction_id', p_original_transaction_id,
    'reason', v_reason
  );

  insert into public.financial_idempotency_keys (
    actor_user_id, operation, idempotency_key, request_payload, status
  ) values (
    v_actor, 'COMPENSATION', v_key, v_payload, 'PROCESSING'
  )
  on conflict (actor_user_id, operation, idempotency_key) do nothing
  returning id into v_idempotency_id;

  if v_idempotency_id is null then
    select *
      into v_idempotency
    from public.financial_idempotency_keys
    where actor_user_id = v_actor
      and operation = 'COMPENSATION'
      and idempotency_key = v_key
    for update;

    if not found then
      raise exception 'Unable to resolve idempotency record; retry the request.'
        using errcode = '40001';
    end if;
    if v_idempotency.request_payload is distinct from v_payload then
      raise exception 'Idempotency key was already used with a different request.'
        using errcode = '22023';
    end if;
    if v_idempotency.status = 'COMPLETED' then
      select fa.*
        into v_account
      from public.transactions tx
      join public.financial_accounts fa on fa.id = tx.account_id
      where tx.id = v_idempotency.result_id;

      if not found or not public.can_write_financial_account(v_account.id) then
        raise exception 'Current ledger.write permission is required to replay this result.'
          using errcode = '42501';
      end if;
      return v_idempotency.result_id;
    end if;
    raise exception 'Matching operation is not completed; retry shortly.'
      using errcode = '40001';
  end if;

  select *
    into v_original
  from public.transactions
  where id = p_original_transaction_id
  for update;

  if not found then
    raise exception 'Original transaction not found.' using errcode = 'P0002';
  end if;
  if v_original.entry_kind in ('TRANSFER', 'COMPENSATION') then
    raise exception 'A transfer leg or compensation cannot be compensated by this RPC.'
      using errcode = '22023';
  end if;

  select *
    into v_account
  from public.financial_accounts
  where id = v_original.account_id
  for update;

  if not found then
    raise exception 'Original financial account does not exist.'
      using errcode = 'P0002';
  end if;
  if not public.can_write_financial_account(v_account.id) then
    raise exception 'You do not have ledger.write permission for this account.'
      using errcode = '42501';
  end if;

  if exists (
    select 1
    from public.transactions tx
    where tx.reversal_of_id = v_original.id
  ) then
    raise exception 'This transaction has already been compensated.'
      using errcode = '23505';
  end if;

  v_direction := case
    when v_original.direction = 'CREDIT' then 'DEBIT'
    else 'CREDIT'
  end;

  insert into public.transactions (
    owner_user_id,
    created_by_user_id,
    account_id,
    personal_space_id,
    business_space_id,
    activity_id,
    direction,
    entry_kind,
    amount,
    currency,
    category,
    label,
    channel,
    reference_code,
    transfer_id,
    reversal_of_id,
    idempotency_key,
    occurred_at
  ) values (
    v_original.owner_user_id,
    v_actor,
    v_account.id,
    v_account.personal_space_id,
    v_account.business_space_id,
    v_account.activity_id,
    v_direction,
    'COMPENSATION',
    v_original.amount,
    v_original.currency,
    v_original.category,
    'Compensation: ' || v_reason,
    'MANUAL',
    'CMP-' || gen_random_uuid()::text,
    null,
    v_original.id,
    'rpc:' || gen_random_uuid()::text,
    now()
  )
  returning id into v_compensation_id;

  update public.financial_idempotency_keys
  set status = 'COMPLETED',
      result_id = v_compensation_id,
      completed_at = now()
  where id = v_idempotency_id;

  return v_compensation_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Expose only the three reviewed RPC entry points to authenticated users.
-- ---------------------------------------------------------------------------

revoke all on function public.create_manual_transaction(
  uuid, text, numeric, text, text, text, text, timestamptz, text
) from public, anon, authenticated;
grant execute on function public.create_manual_transaction(
  uuid, text, numeric, text, text, text, text, timestamptz, text
) to authenticated;

revoke all on function public.create_transfer(
  uuid, uuid, numeric, text, text, timestamptz, text
) from public, anon, authenticated;
grant execute on function public.create_transfer(
  uuid, uuid, numeric, text, text, timestamptz, text
) to authenticated;

revoke all on function public.compensate_transaction(uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.compensate_transaction(uuid, text, text)
  to authenticated;

commit;

-- IMPLEMENTATION NOTES / REQUIRED TESTS:
-- - The account helper is private; it derives the actor only from auth.uid().
-- - Idempotency reservation, journal writes and completion share one DB txn.
-- - Transfer legs are checked by deferred constraint triggers at commit.
-- - A failed statement rolls back the idempotency reservation automatically.
-- - OPENING_BALANCE is deliberately excluded from manual entry RPC.
-- - Transfer compensation is deliberately excluded; it needs a dedicated
--   two-leg reversal RPC and its own business rules.
-- - No direct INSERT/UPDATE/DELETE privileges are granted on transactions.
-- - This draft requires parser, RLS, integration and concurrency testing.
