
alter table public.interspace_transfers rename column accepted_by to responded_by;
alter index public.interspace_transfers_accepted_by_idx rename to interspace_transfers_responded_by_idx;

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
 update public.interspace_transfers set status='accepted',responded_by=actor_id,responded_at=now(),
  source_transaction_id=src_tx,destination_transaction_id=dst_tx,updated_at=now() where id=tr.id;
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
 update public.interspace_transfers set status='rejected',responded_by=actor_id,responded_at=now(),
  reject_reason=nullif(btrim(target_reason),''),updated_at=now() where id=tr.id;
 return jsonb_build_object('transfer_id',tr.id,'status','rejected');
end;
$function$;
