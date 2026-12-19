-- Deployed live definition snapshot; read-only extraction on 2026-12-19.
-- Supabase project ref: mpsbzyiewkfanjmisogt
-- Source: pg_get_functiondef; NOT a migration and must not be applied.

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

 -- The initiator must be authorized in the source workspace only.
 -- The destination owner grants acceptance through their own authenticated session.
 if not app_private.has_permission('accounts.read',src.workspace_id,src.activity_id)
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
$function$

