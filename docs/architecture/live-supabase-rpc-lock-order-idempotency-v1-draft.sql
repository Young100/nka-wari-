-- Nka Wari — live RPC lock-order and idempotency hardening v1 (DRAFT)
-- Prerequisite: live document reference foundation v1 (TRF reference column/trigger).
-- Source definitions captured read-only from Supabase project mpsbzyiewkfanjmisogt on 2026-12-19.
-- Review artifact only. Do not apply to remote Supabase without explicit approval.

-- Additive draft. Prerequisite: live document reference foundation v1.
-- No SQL in this file has been applied to the remote Supabase project.
begin;

do $preflight$
begin
 if not exists (
  select 1 from pg_catalog.pg_attribute
  where attrelid='public.interspace_transfers'::regclass
    and attname='reference' and not attisdropped and attnotnull
 ) or not exists (
  select 1 from pg_catalog.pg_attribute
  where attrelid='public.transactions'::regclass
    and attname='reference' and not attisdropped and attnotnull
 ) then
  raise exception 'Preflight failed: apply live document reference foundation before RPC hardening';
 end if;

 if not exists (
  select 1 from pg_catalog.pg_trigger
  where tgrelid='public.interspace_transfers'::regclass
    and tgname='interspace_transfers_assign_reference' and not tgisinternal
 ) or not exists (
  select 1 from pg_catalog.pg_trigger
  where tgrelid='public.transactions'::regclass
    and tgname='transactions_assign_reference' and not tgisinternal
 ) then
  raise exception 'Preflight failed: document reference assignment triggers are missing';
 end if;

 if exists (
  select 1 from public.interspace_transfers
  where idempotency_key is null or btrim(idempotency_key)=''
     or idempotency_key is distinct from btrim(idempotency_key)
     or char_length(idempotency_key) not between 1 and 128
 ) then
  raise exception 'Preflight failed: NULL or invalid interspace transfer idempotency key exists';
 end if;
end;
$preflight$;

alter table public.interspace_transfers
 drop constraint if exists interspace_transfers_idempotency_key_check;
alter table public.interspace_transfers alter column idempotency_key set not null;
alter table public.interspace_transfers
 add constraint interspace_transfers_idempotency_key_check
 check (idempotency_key=btrim(idempotency_key) and char_length(idempotency_key) between 1 and 128);

-- Private helper: lock every distinct existing account UUID in total order.
create or replace function app_private.lock_financial_accounts_in_order(target_account_ids uuid[])
returns void
language plpgsql
security invoker
set search_path = ''
as $function$
declare
 account_id uuid;
begin
 for account_id in
  select distinct u.candidate_id
  from pg_catalog.unnest(coalesce(target_account_ids, '{}'::uuid[])) as u(candidate_id)
  where u.candidate_id is not null
  order by u.candidate_id
 loop
  perform 1 from public.financial_accounts fa where fa.id=account_id for update;
  if not found then
   raise exception 'Financial account not found: %',account_id using errcode='P0002';
  end if;
 end loop;
end;
$function$;

revoke all on function app_private.lock_financial_accounts_in_order(uuid[])
 from public, anon, authenticated, service_role;


-- ===== create_interspace_transfer =====
CREATE OR REPLACE FUNCTION app_private.create_interspace_transfer(target_source_account_id uuid, target_destination_account_id uuid, target_source_amount numeric, target_destination_amount numeric, target_exchange_rate numeric DEFAULT NULL::numeric, target_exchange_rate_source text DEFAULT NULL::text, target_exchange_rate_provider text DEFAULT NULL::text, target_exchange_rate_at timestamp with time zone DEFAULT NULL::timestamp with time zone, target_fee_amount numeric DEFAULT 0, target_idempotency_key text DEFAULT NULL::text, target_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 actor_id uuid := (select auth.uid());
 src public.financial_accounts%rowtype;
 dst public.financial_accounts%rowtype;
 existing public.interspace_transfers%rowtype;
 transfer_id uuid;
 normalized_idempotency_key text;
begin
 normalized_idempotency_key := nullif(btrim(target_idempotency_key), '');
 if actor_id is null then raise exception 'Authentication required' using errcode='42501'; end if;
 if target_source_amount is null or target_destination_amount is null
  or target_source_amount<=0 or target_destination_amount<=0 or coalesce(target_fee_amount,0)<0 then
  raise exception 'Invalid transfer amounts' using errcode='22023'; end if;
 if target_note is not null and char_length(target_note)>1000 then raise exception 'Note is too long' using errcode='22023'; end if;
 if normalized_idempotency_key is null or char_length(normalized_idempotency_key) not between 1 and 128 then
  raise exception 'A non-empty idempotency key of at most 128 characters is required' using errcode='22023'; end if;

 perform app_private.lock_financial_accounts_in_order(array[target_source_account_id,target_destination_account_id]::uuid[]);
 select * into src from public.financial_accounts where id=target_source_account_id;
 select * into dst from public.financial_accounts where id=target_destination_account_id;
 if src.id is null or dst.id is null then raise exception 'Transfer account not found' using errcode='P0002'; end if;
 if src.workspace_id=dst.workspace_id then raise exception 'Use the same-workspace transfer flow' using errcode='23514'; end if;

 -- The initiator must be authorized in the source workspace only.
 -- The destination owner grants acceptance through their own authenticated session.
 if not app_private.has_permission('accounts.read',src.workspace_id,src.activity_id)
  or not app_private.has_permission('transfers.interspace.send',src.workspace_id,src.activity_id) then
  raise exception 'Missing permission to initiate this transfer' using errcode='42501'; end if;



 if src.currency=dst.currency then
  if target_exchange_rate is not null or target_exchange_rate_source is not null
   or target_exchange_rate_provider is not null or target_exchange_rate_at is not null then
   raise exception 'Same-currency transfers do not use an exchange rate' using errcode='23514'; end if;
 else
  if target_exchange_rate is null or target_exchange_rate<=0
   or target_exchange_rate_source not in ('provider','manual') or target_exchange_rate_at is null
   or (target_exchange_rate_source='provider' and nullif(btrim(target_exchange_rate_provider),'') is null)
   or (target_exchange_rate_source='manual' and target_exchange_rate_provider is not null) then
   raise exception 'A valid provider or manual exchange rate is required' using errcode='23514'; end if;
 end if;

 raise notice 'CI DEBUG create key=%, src=%, dst=%, source_workspace=%',
  normalized_idempotency_key,src.id,dst.id,src.workspace_id;
 select * into existing from public.interspace_transfers
 where source_workspace_id=src.workspace_id and idempotency_key=normalized_idempotency_key;
 if found then
  raise notice 'CI DEBUG existing key=%, id=%, src=%, dst=%, amount=%',
   existing.idempotency_key,existing.id,existing.source_account_id,existing.destination_account_id,existing.source_amount;
  if existing.source_account_id is distinct from src.id
   or existing.destination_account_id is distinct from dst.id
   or existing.source_workspace_id is distinct from src.workspace_id
   or existing.destination_workspace_id is distinct from dst.workspace_id
   or existing.source_activity_id is distinct from src.activity_id
   or existing.destination_activity_id is distinct from dst.activity_id
   or existing.source_workspace_type is distinct from src.workspace_type
   or existing.destination_workspace_type is distinct from dst.workspace_type
   or existing.source_amount is distinct from target_source_amount
   or existing.destination_amount is distinct from target_destination_amount
   or existing.source_currency is distinct from src.currency
   or existing.destination_currency is distinct from dst.currency
   or existing.fee_amount is distinct from coalesce(target_fee_amount,0)
   or existing.fee_currency is distinct from src.currency
   or existing.exchange_rate is distinct from target_exchange_rate
   or existing.exchange_rate_source is distinct from target_exchange_rate_source
   or existing.exchange_rate_provider is distinct from target_exchange_rate_provider
   or existing.exchange_rate_at is distinct from target_exchange_rate_at
   or existing.note is distinct from target_note then
   raise exception 'Idempotency key already used with a different transfer payload' using errcode='23505';
  end if;
  return jsonb_build_object('transfer_id',existing.id,'status',existing.status,
   'reference',existing.reference,'idempotent_replay',true);
 end if;

 if src.status<>'active' or dst.status<>'active' then raise exception 'Both accounts must be active' using errcode='23514'; end if;
 if not exists(select 1 from public.workspaces w where w.id=src.workspace_id and w.status='active')
  or not exists(select 1 from public.workspaces w where w.id=dst.workspace_id and w.status='active') then
  raise exception 'Both workspaces must be active' using errcode='23514'; end if;

 insert into public.interspace_transfers(
  source_workspace_id,source_workspace_type,source_activity_id,source_account_id,
  destination_workspace_id,destination_workspace_type,destination_activity_id,destination_account_id,
  requested_by,source_amount,source_currency,destination_amount,destination_currency,
  exchange_rate,exchange_rate_source,exchange_rate_provider,exchange_rate_at,
  fee_amount,fee_currency,idempotency_key,note
 ) values (
  src.workspace_id,src.workspace_type,src.activity_id,src.id,
  dst.workspace_id,dst.workspace_type,dst.activity_id,dst.id,
  actor_id,target_source_amount,src.currency,target_destination_amount,dst.currency,
  target_exchange_rate,target_exchange_rate_source,target_exchange_rate_provider,target_exchange_rate_at,
  coalesce(target_fee_amount,0),src.currency,normalized_idempotency_key,target_note
 ) returning id into transfer_id;
 return jsonb_build_object('transfer_id',transfer_id,'status','pending_acceptance',
  'reference',(select it.reference from public.interspace_transfers it where it.id=transfer_id),
  'expires_at',now()+interval '7 days','source_amount',target_source_amount,'source_currency',src.currency,
  'destination_amount',target_destination_amount,'destination_currency',dst.currency);
exception when unique_violation then
 raise notice 'CI DEBUG unique collision key=%, src=%, dst=%',normalized_idempotency_key,src.id,dst.id;
 select * into existing from public.interspace_transfers
 where source_workspace_id=src.workspace_id and idempotency_key=normalized_idempotency_key;
 if not found then raise; end if;
 raise notice 'CI DEBUG winner key=%, id=%, src=%, dst=%',
  existing.idempotency_key,existing.id,existing.source_account_id,existing.destination_account_id;
 if existing.source_account_id is distinct from src.id
   or existing.destination_account_id is distinct from dst.id
   or existing.source_workspace_id is distinct from src.workspace_id
   or existing.destination_workspace_id is distinct from dst.workspace_id
   or existing.source_activity_id is distinct from src.activity_id
   or existing.destination_activity_id is distinct from dst.activity_id
   or existing.source_workspace_type is distinct from src.workspace_type
   or existing.destination_workspace_type is distinct from dst.workspace_type
   or existing.source_amount is distinct from target_source_amount
   or existing.destination_amount is distinct from target_destination_amount
   or existing.source_currency is distinct from src.currency
   or existing.destination_currency is distinct from dst.currency
   or existing.fee_amount is distinct from coalesce(target_fee_amount,0)
   or existing.fee_currency is distinct from src.currency
   or existing.exchange_rate is distinct from target_exchange_rate
   or existing.exchange_rate_source is distinct from target_exchange_rate_source
   or existing.exchange_rate_provider is distinct from target_exchange_rate_provider
   or existing.exchange_rate_at is distinct from target_exchange_rate_at
   or existing.note is distinct from target_note then
  raise exception 'Idempotency key already used with a different transfer payload' using errcode='23505';
 end if;
 return jsonb_build_object('transfer_id',existing.id,'status',existing.status,
  'reference',existing.reference,'idempotent_replay',true);
end;
$function$;

-- ===== accept_interspace_transfer =====
CREATE OR REPLACE FUNCTION app_private.accept_interspace_transfer(target_transfer_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 actor_id uuid := (select auth.uid());
 tr public.interspace_transfers%rowtype;
 src public.financial_accounts%rowtype;
 dst public.financial_accounts%rowtype;
 src_tx uuid; dst_tx uuid; fee_tx uuid;
begin
 if actor_id is null then raise exception 'Authentication required' using errcode='42501'; end if;
 select * into tr from public.interspace_transfers where id=target_transfer_id for update;
 if not found then raise exception 'Transfer request not found' using errcode='P0002'; end if;
 if tr.status='accepted' then
  if not app_private.has_permission('transfers.interspace.accept',tr.destination_workspace_id,tr.destination_activity_id)
   or not app_private.has_permission('accounts.read',tr.destination_workspace_id,tr.destination_activity_id) then
   raise exception 'Missing permission to read accepted transfer result' using errcode='42501';
  end if;
  select id into fee_tx from public.transactions
  where related_transaction_id=tr.source_transaction_id
   and transaction_type='expense'
   and description='Frais liés au transfert inter-espace '||tr.id::text
  order by created_at desc limit 1;
  return jsonb_build_object('transfer_id',tr.id,'status',tr.status,
   'source_transaction_id',tr.source_transaction_id,
   'destination_transaction_id',tr.destination_transaction_id,
   'fee_transaction_id',fee_tx,'reference',tr.reference,'idempotent_replay',true);
 end if;
 if tr.status<>'pending_acceptance' then
  return jsonb_build_object('transfer_id',tr.id,'status',tr.status,'idempotent_replay',true);
 end if;
 if now()>=tr.expires_at then
  update public.interspace_transfers set status='expired',responded_at=now(),updated_at=now() where id=tr.id;
  return jsonb_build_object('transfer_id',tr.id,'status','expired');
 end if;
 if not app_private.has_permission('transfers.interspace.accept',tr.destination_workspace_id,tr.destination_activity_id)
  or not app_private.has_permission('accounts.read',tr.destination_workspace_id,tr.destination_activity_id) then
  raise exception 'Missing permission to accept this transfer' using errcode='42501'; end if;
 perform app_private.lock_financial_accounts_in_order(array[tr.source_account_id,tr.destination_account_id]::uuid[]);
 select * into src from public.financial_accounts where id=tr.source_account_id;
 select * into dst from public.financial_accounts where id=tr.destination_account_id;
 if src.id is null or dst.id is null or src.status<>'active' or dst.status<>'active'
  or src.workspace_id<>tr.source_workspace_id or dst.workspace_id<>tr.destination_workspace_id
  or src.currency<>tr.source_currency or dst.currency<>tr.destination_currency then
  raise exception 'Transfer accounts are no longer valid or active' using errcode='23514'; end if;
 if not exists(select 1 from public.workspaces w where w.id=tr.source_workspace_id and w.status='active')
  or not exists(select 1 from public.workspaces w where w.id=tr.destination_workspace_id and w.status='active') then
  raise exception 'Both workspaces must remain active' using errcode='23514'; end if;

 perform set_config('app_private.interspace_posting','on',true);
 insert into public.transactions(
  workspace_id,workspace_type,activity_id,transaction_type,status,amount,currency,
  financial_account_id,description,transaction_date,interspace_transfer_id
 ) values (
  tr.source_workspace_id,tr.source_workspace_type,tr.source_activity_id,
  'interspace_transfer_out','draft',tr.source_amount,tr.source_currency,tr.source_account_id,
  coalesce(tr.note,'Transfert vers un autre espace'),now(),tr.id
 ) returning id into src_tx;
 insert into public.transactions(
  workspace_id,workspace_type,activity_id,transaction_type,status,amount,currency,
  financial_account_id,description,transaction_date,interspace_transfer_id
 ) values (
  tr.destination_workspace_id,tr.destination_workspace_type,tr.destination_activity_id,
  'interspace_transfer_in','draft',tr.destination_amount,tr.destination_currency,tr.destination_account_id,
  coalesce(tr.note,'Transfert reçu depuis un autre espace'),now(),tr.id
 ) returning id into dst_tx;
 insert into public.transaction_entries(transaction_id,financial_account_id,amount,currency,entry_role)
 values
  (src_tx,tr.source_account_id,-tr.source_amount,tr.source_currency,'interspace_transfer_out'),
  (dst_tx,tr.destination_account_id,tr.destination_amount,tr.destination_currency,'interspace_transfer_in');
 if tr.fee_amount>0 then
  insert into public.transactions(
   workspace_id,workspace_type,activity_id,transaction_type,status,amount,currency,
   financial_account_id,description,transaction_date,related_transaction_id
  ) values (
   tr.source_workspace_id,tr.source_workspace_type,tr.source_activity_id,'expense','draft',
   tr.fee_amount,tr.fee_currency,tr.source_account_id,
   'Frais liés au transfert inter-espace '||tr.id::text,now(),src_tx
  ) returning id into fee_tx;
  insert into public.transaction_entries(transaction_id,financial_account_id,amount,currency,entry_role)
  values(fee_tx,tr.source_account_id,-tr.fee_amount,tr.fee_currency,'expense');
 end if;
 perform set_config('app_private.validating_transaction','on',true);
 update public.transactions set status='validated',validated_by=actor_id,validated_at=now(),updated_at=now()
 where id in (src_tx,dst_tx) or (fee_tx is not null and id=fee_tx);
 perform set_config('app_private.validating_transaction','off',true);
 perform set_config('app_private.interspace_posting','off',true);
 update public.interspace_transfers set status='accepted',responded_by=actor_id,responded_at=now(),
  source_transaction_id=src_tx,destination_transaction_id=dst_tx,updated_at=now() where id=tr.id;
 return jsonb_build_object('transfer_id',tr.id,'status','accepted',
  'source_transaction_id',src_tx,'destination_transaction_id',dst_tx,'fee_transaction_id',fee_tx,
  'reference',tr.reference,'idempotent_replay',false);
exception when others then
 perform set_config('app_private.validating_transaction','off',true);
 perform set_config('app_private.interspace_posting','off',true);
 raise;
end;
$function$;

-- ===== validate_transaction =====
CREATE OR REPLACE FUNCTION app_private.validate_transaction(target_transaction_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    perform app_private.lock_financial_accounts_in_order(array(
      select distinct e.financial_account_id
      from public.transaction_entries e
      where e.transaction_id = original_tx.id
      order by e.financial_account_id
    ));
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
    perform app_private.lock_financial_accounts_in_order(array[tx.financial_account_id,tx.destination_account_id]::uuid[]);
    select * into source_account from public.financial_accounts where id = tx.financial_account_id;
    select * into destination_account from public.financial_accounts where id = tx.destination_account_id;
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
    perform app_private.lock_financial_accounts_in_order(array[tx.financial_account_id]::uuid[]);
    select * into source_account from public.financial_accounts where id = tx.financial_account_id;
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

-- ===== reverse_interspace_transfer =====
CREATE OR REPLACE FUNCTION app_private.reverse_interspace_transfer(target_transfer_id uuid, target_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 actor_id uuid := (select auth.uid());
 normalized_reason text;
 tr public.interspace_transfers%rowtype;
 src_original public.transactions%rowtype;
 dst_original public.transactions%rowtype;
 src_reversal_id uuid;
 dst_reversal_id uuid;
 src_result jsonb;
 dst_result jsonb;
begin
 if actor_id is null then raise exception 'Authentication required' using errcode='42501'; end if;
 if target_reason is null or char_length(btrim(target_reason)) not between 3 and 1000 then
  raise exception 'A reversal reason between 3 and 1000 characters is required' using errcode='23514'; end if;
 normalized_reason := btrim(target_reason);

 select * into tr from public.interspace_transfers where id=target_transfer_id for update;
 if not found then raise exception 'Interspace transfer not found' using errcode='P0002'; end if;
 if tr.status<>'accepted' then raise exception 'Only an accepted transfer can be reversed' using errcode='23514'; end if;

 if not app_private.has_permission('transactions.reverse',tr.source_workspace_id,tr.source_activity_id)
  or not app_private.has_permission('transactions.reverse',tr.destination_workspace_id,tr.destination_activity_id) then
  raise exception 'Reversal permission is required in both workspaces' using errcode='42501'; end if;

 if tr.reversed_at is not null then
  if tr.source_reversal_transaction_id is null or tr.destination_reversal_transaction_id is null then
   raise exception 'Transfer reversal metadata is incomplete' using errcode='23514';
  end if;
  if tr.reversal_reason is distinct from normalized_reason then
   raise exception 'Transfer was already reversed with a different reason' using errcode='23505';
  end if;
  return jsonb_build_object('transfer_id',tr.id,'status','reversed',
   'source_reversal_transaction_id',tr.source_reversal_transaction_id,
   'destination_reversal_transaction_id',tr.destination_reversal_transaction_id,
   'fee_reversed',false,'idempotent_replay',true);
 end if;

 perform 1 from public.transactions tx
 where tx.id = any(array[tr.source_transaction_id,tr.destination_transaction_id]::uuid[])
 order by tx.id
 for update;
 select * into src_original from public.transactions
 where id=tr.source_transaction_id and interspace_transfer_id=tr.id
  and transaction_type='interspace_transfer_out' and status='validated';
 select * into dst_original from public.transactions
 where id=tr.destination_transaction_id and interspace_transfer_id=tr.id
  and transaction_type='interspace_transfer_in' and status='validated';
 if src_original.id is null or dst_original.id is null then
  raise exception 'Both original transfer ledger legs must be validated' using errcode='23514'; end if;

 if exists(select 1 from public.transactions where reversal_of_transaction_id in (src_original.id,dst_original.id)) then
  raise exception 'At least one transfer leg already has a reversal' using errcode='23505'; end if;

 perform app_private.lock_financial_accounts_in_order(array(
  select distinct te.financial_account_id
  from public.transaction_entries te
  where te.transaction_id in (src_original.id,dst_original.id)
  order by te.financial_account_id
 ));
 perform set_config('app_private.internal_transaction_write','on',true);
 insert into public.transactions(
  workspace_id,workspace_type,activity_id,transaction_type,status,amount,currency,
  financial_account_id,description,transaction_date,reversal_of_transaction_id,correction_reason
 ) values (
  src_original.workspace_id,src_original.workspace_type,src_original.activity_id,'reversal','draft',
  src_original.amount,src_original.currency,src_original.financial_account_id,
  'Contrepassation du transfert inter-espace '||tr.id::text,now(),src_original.id,btrim(target_reason)
 ) returning id into src_reversal_id;

 insert into public.transactions(
  workspace_id,workspace_type,activity_id,transaction_type,status,amount,currency,
  financial_account_id,description,transaction_date,reversal_of_transaction_id,correction_reason
 ) values (
  dst_original.workspace_id,dst_original.workspace_type,dst_original.activity_id,'reversal','draft',
  dst_original.amount,dst_original.currency,dst_original.financial_account_id,
  'Contrepassation du transfert inter-espace '||tr.id::text,now(),dst_original.id,btrim(target_reason)
 ) returning id into dst_reversal_id;
 perform set_config('app_private.internal_transaction_write','off',true);

 src_result:=app_private.validate_transaction(src_reversal_id);
 dst_result:=app_private.validate_transaction(dst_reversal_id);

 update public.interspace_transfers set
  reversed_at=now(),reversed_by=actor_id,
  source_reversal_transaction_id=src_reversal_id,
  destination_reversal_transaction_id=dst_reversal_id,
  reversal_reason=normalized_reason,updated_at=now()
 where id=tr.id;

 return jsonb_build_object(
  'transfer_id',tr.id,'status','reversed',
  'source_reversal_transaction_id',src_reversal_id,
  'destination_reversal_transaction_id',dst_reversal_id,
  'fee_reversed',false,'idempotent_replay',false
 );
exception when others then
 perform set_config('app_private.internal_transaction_write','off',true);
 raise;
end;
$function$;

-- ===== reverse_transaction =====
CREATE OR REPLACE FUNCTION app_private.reverse_transaction(target_transaction_id uuid, target_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 actor_id uuid := (select auth.uid());
 normalized_reason text := btrim(target_reason);
 existing_reversal public.transactions%rowtype;
 existing_entry_count integer;
 original_tx public.transactions%rowtype;
 reversal_id uuid;
 result jsonb;
begin
 normalized_reason := btrim(target_reason);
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
 select * into existing_reversal from public.transactions
 where reversal_of_transaction_id=original_tx.id;
 if found then
  if existing_reversal.correction_reason is distinct from normalized_reason then
   raise exception 'Transaction was already reversed with a different reason' using errcode='23505';
  end if;
  if existing_reversal.status<>'validated' then
   raise exception 'Existing reversal is not validated' using errcode='55000';
  end if;
  select count(*)::integer into existing_entry_count
  from public.transaction_entries where transaction_id=existing_reversal.id;
  return jsonb_build_object('transaction_id',existing_reversal.id,'status',existing_reversal.status,
   'entries_created',existing_entry_count,'fee_transaction_id',null,
   'reversal_of_transaction_id',original_tx.id,'idempotent_replay',true);
 end if;
 perform set_config('app_private.internal_transaction_write','on',true);
 insert into public.transactions(
  workspace_id,workspace_type,activity_id,transaction_type,status,amount,currency,
  financial_account_id,description,transaction_date,reversal_of_transaction_id,correction_reason,created_by
 ) values (
  original_tx.workspace_id,original_tx.workspace_type,original_tx.activity_id,'reversal','draft',
  original_tx.amount,original_tx.currency,original_tx.financial_account_id,
  'Contrepassation de la transaction '||original_tx.id::text,now(),original_tx.id,normalized_reason,actor_id
 ) returning id into reversal_id;
 perform set_config('app_private.internal_transaction_write','off',true);
 result:=app_private.validate_transaction(reversal_id);
 return result||jsonb_build_object('reversal_of_transaction_id',original_tx.id,'idempotent_replay',false);
exception when others then
 perform set_config('app_private.internal_transaction_write','off',true);
 raise;
end;
$function$;

commit;
