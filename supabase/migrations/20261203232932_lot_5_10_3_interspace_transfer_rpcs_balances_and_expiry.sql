
create or replace function app_private.create_interspace_transfer(
  target_source_account_id uuid,
  target_destination_account_id uuid,
  target_source_amount numeric,
  target_destination_amount numeric,
  target_exchange_rate numeric default null,
  target_exchange_rate_source text default null,
  target_exchange_rate_provider text default null,
  target_exchange_rate_at timestamptz default null,
  target_fee_amount numeric default 0,
  target_idempotency_key text default null,
  target_note text default null
) returns jsonb
language plpgsql security definer set search_path=''
as $function$
declare
 actor_id uuid := (select auth.uid());
 src public.financial_accounts%rowtype;
 dst public.financial_accounts%rowtype;
 existing public.interspace_transfers%rowtype;
 transfer_id uuid;
begin
 if actor_id is null then raise exception 'Authentication required' using errcode='42501'; end if;
 if target_source_amount is null or target_destination_amount is null
  or target_source_amount<=0 or target_destination_amount<=0 or coalesce(target_fee_amount,0)<0 then
  raise exception 'Invalid transfer amounts' using errcode='22023'; end if;
 if target_note is not null and char_length(target_note)>1000 then raise exception 'Note is too long' using errcode='22023'; end if;
 if target_idempotency_key is not null and char_length(target_idempotency_key) not between 8 and 200 then
  raise exception 'Invalid idempotency key' using errcode='22023'; end if;

 select * into src from public.financial_accounts where id=target_source_account_id for update;
 select * into dst from public.financial_accounts where id=target_destination_account_id for update;
 if src.id is null or dst.id is null then raise exception 'Transfer account not found' using errcode='P0002'; end if;
 if src.workspace_id=dst.workspace_id then raise exception 'Use the same-workspace transfer flow' using errcode='23514'; end if;
 if src.status<>'active' or dst.status<>'active' then raise exception 'Both accounts must be active' using errcode='23514'; end if;
 if not app_private.has_permission('accounts.read',src.workspace_id,src.activity_id)
  or not app_private.has_permission('accounts.read',dst.workspace_id,dst.activity_id)
  or not app_private.has_permission('transfers.interspace.send',src.workspace_id,src.activity_id) then
  raise exception 'Missing permission to initiate this transfer' using errcode='42501'; end if;
 if not exists(select 1 from public.workspaces w where w.id=src.workspace_id and w.status='active')
  or not exists(select 1 from public.workspaces w where w.id=dst.workspace_id and w.status='active') then
  raise exception 'Both workspaces must be active' using errcode='23514'; end if;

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

 if target_idempotency_key is not null then
  select * into existing from public.interspace_transfers
  where source_workspace_id=src.workspace_id and idempotency_key=target_idempotency_key;
  if found then
   if existing.source_account_id<>src.id or existing.destination_account_id<>dst.id
    or existing.source_amount<>target_source_amount or existing.destination_amount<>target_destination_amount
    or existing.fee_amount<>coalesce(target_fee_amount,0)
    or existing.exchange_rate is distinct from target_exchange_rate then
    raise exception 'Idempotency key already used with a different transfer payload' using errcode='23505';
   end if;
   return jsonb_build_object('transfer_id',existing.id,'status',existing.status,'idempotent_replay',true);
  end if;
 end if;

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
  coalesce(target_fee_amount,0),src.currency,target_idempotency_key,target_note
 ) returning id into transfer_id;
 return jsonb_build_object('transfer_id',transfer_id,'status','pending_acceptance',
  'expires_at',now()+interval '7 days','source_amount',target_source_amount,'source_currency',src.currency,
  'destination_amount',target_destination_amount,'destination_currency',dst.currency);
end;
$function$;

create or replace function app_private.accept_interspace_transfer(target_transfer_id uuid)
returns jsonb language plpgsql security definer set search_path=''
as $function$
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
 if tr.status<>'pending_acceptance' then return jsonb_build_object('transfer_id',tr.id,'status',tr.status); end if;
 if now()>=tr.expires_at then
  update public.interspace_transfers set status='expired',responded_at=now(),updated_at=now() where id=tr.id;
  return jsonb_build_object('transfer_id',tr.id,'status','expired');
 end if;
 if not app_private.has_permission('transfers.interspace.accept',tr.destination_workspace_id,tr.destination_activity_id)
  or not app_private.has_permission('accounts.read',tr.destination_workspace_id,tr.destination_activity_id) then
  raise exception 'Missing permission to accept this transfer' using errcode='42501'; end if;

 select * into src from public.financial_accounts where id=tr.source_account_id for update;
 select * into dst from public.financial_accounts where id=tr.destination_account_id for update;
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

 update public.interspace_transfers set status='accepted',accepted_by=actor_id,responded_at=now(),
  source_transaction_id=src_tx,destination_transaction_id=dst_tx,updated_at=now()
 where id=tr.id;
 return jsonb_build_object('transfer_id',tr.id,'status','accepted',
  'source_transaction_id',src_tx,'destination_transaction_id',dst_tx,'fee_transaction_id',fee_tx);
exception when others then
 perform set_config('app_private.validating_transaction','off',true);
 perform set_config('app_private.interspace_posting','off',true);
 raise;
end;
$function$;

create or replace function app_private.reject_interspace_transfer(
 target_transfer_id uuid,target_reason text default null
) returns jsonb language plpgsql security definer set search_path=''
as $function$
declare actor_id uuid := (select auth.uid()); tr public.interspace_transfers%rowtype;
begin
 if actor_id is null then raise exception 'Authentication required' using errcode='42501'; end if;
 select * into tr from public.interspace_transfers where id=target_transfer_id for update;
 if not found then raise exception 'Transfer request not found' using errcode='P0002'; end if;
 if tr.status<>'pending_acceptance' then return jsonb_build_object('transfer_id',tr.id,'status',tr.status); end if;
 if not app_private.has_permission('transfers.interspace.accept',tr.destination_workspace_id,tr.destination_activity_id) then
  raise exception 'Missing permission to reject this transfer' using errcode='42501'; end if;
 if now()>=tr.expires_at then
  update public.interspace_transfers set status='expired',responded_at=now(),updated_at=now() where id=tr.id;
  return jsonb_build_object('transfer_id',tr.id,'status','expired');
 end if;
 if target_reason is not null and char_length(target_reason)>1000 then raise exception 'Rejection reason is too long' using errcode='22023'; end if;
 update public.interspace_transfers set status='rejected',accepted_by=actor_id,responded_at=now(),
  reject_reason=nullif(btrim(target_reason),''),updated_at=now() where id=tr.id;
 return jsonb_build_object('transfer_id',tr.id,'status','rejected');
end;
$function$;

create or replace function app_private.expire_interspace_transfers()
returns integer language plpgsql security definer set search_path=''
as $function$
declare affected integer;
begin
 update public.interspace_transfers set status='expired',responded_at=now(),updated_at=now()
 where status='pending_acceptance' and expires_at<=now();
 get diagnostics affected=row_count;
 return affected;
end;
$function$;

create or replace view public.account_available_balances with (security_invoker=true) as
select fa.id as financial_account_id,fa.workspace_id,fa.activity_id,fa.currency,
 app_private.get_account_balance(fa.id)::numeric(20,4) as posted_balance,
 coalesce((select sum(it.source_amount+it.fee_amount) from public.interspace_transfers it
  where it.source_account_id=fa.id and it.status='pending_acceptance' and it.expires_at>now()),0)::numeric(20,4) as reserved_outgoing,
 (app_private.get_account_balance(fa.id)-coalesce((select sum(it.source_amount+it.fee_amount)
  from public.interspace_transfers it where it.source_account_id=fa.id
  and it.status='pending_acceptance' and it.expires_at>now()),0))::numeric(20,4) as available_balance
from public.financial_accounts fa;
grant select on public.account_available_balances to authenticated,service_role;

create or replace function app_private.guard_financial_account_closure_balance()
returns trigger language plpgsql security definer set search_path=''
as $function$
declare current_balance numeric(20,4);
begin
 if old.status<>'closed' and new.status='closed' then
  select coalesce(sum(te.amount),0) into current_balance from public.transaction_entries te
  join public.transactions t on t.id=te.transaction_id
  where te.financial_account_id=old.id and t.status='validated';
  if current_balance<>0 then raise exception 'Account balance must be zero before closure' using errcode='23514'; end if;
  if exists(select 1 from public.transactions t where t.status='pending'
    and (t.financial_account_id=old.id or t.destination_account_id=old.id))
   or exists(select 1 from public.transactions t where t.transaction_type='transfer'
    and t.transfer_status in ('processing','disputed')
    and (t.financial_account_id=old.id or t.destination_account_id=old.id))
   or exists(select 1 from public.interspace_transfers it where it.status='pending_acceptance'
    and (it.source_account_id=old.id or it.destination_account_id=old.id) and it.expires_at>now()) then
   raise exception 'Account has pending transactions or an in-progress transfer' using errcode='23514';
  end if;
 end if;
 return new;
end;
$function$;

revoke all on function app_private.create_interspace_transfer(uuid,uuid,numeric,numeric,numeric,text,text,timestamptz,numeric,text,text) from public,anon;
revoke all on function app_private.accept_interspace_transfer(uuid) from public,anon;
revoke all on function app_private.reject_interspace_transfer(uuid,text) from public,anon;
revoke all on function app_private.expire_interspace_transfers() from public,anon,authenticated;
grant execute on function app_private.create_interspace_transfer(uuid,uuid,numeric,numeric,numeric,text,text,timestamptz,numeric,text,text) to authenticated;
grant execute on function app_private.accept_interspace_transfer(uuid) to authenticated;
grant execute on function app_private.reject_interspace_transfer(uuid,text) to authenticated;
grant execute on function app_private.expire_interspace_transfers() to service_role;

create extension if not exists pg_cron;
select cron.schedule(
 'nka-wari-expire-interspace-transfers',
 '*/15 * * * *',
 $$select app_private.expire_interspace_transfers();$$
);
