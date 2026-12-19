
alter table public.interspace_transfers
  add column reversed_at timestamptz,
  add column reversed_by uuid references auth.users(id) on delete restrict,
  add column source_reversal_transaction_id uuid references public.transactions(id) on delete restrict,
  add column destination_reversal_transaction_id uuid references public.transactions(id) on delete restrict,
  add column reversal_reason text;

alter table public.interspace_transfers
  add constraint interspace_transfers_reversal_metadata_check check (
    (
      reversed_at is null and reversed_by is null
      and source_reversal_transaction_id is null
      and destination_reversal_transaction_id is null
      and reversal_reason is null
    )
    or
    (
      status='accepted' and reversed_at is not null and reversed_by is not null
      and source_reversal_transaction_id is not null
      and destination_reversal_transaction_id is not null
      and reversal_reason is not null
      and char_length(btrim(reversal_reason)) between 3 and 1000
    )
  );

create index interspace_transfers_reversed_by_idx on public.interspace_transfers(reversed_by);
create index interspace_transfers_source_reversal_fk_idx on public.interspace_transfers(source_reversal_transaction_id);
create index interspace_transfers_destination_reversal_fk_idx on public.interspace_transfers(destination_reversal_transaction_id);

create or replace function app_private.reverse_interspace_transfer(
 target_transfer_id uuid,
 target_reason text
) returns jsonb
language plpgsql security definer set search_path=''
as $function$
declare
 actor_id uuid := (select auth.uid());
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

 select * into tr from public.interspace_transfers where id=target_transfer_id for update;
 if not found then raise exception 'Interspace transfer not found' using errcode='P0002'; end if;
 if tr.status<>'accepted' then raise exception 'Only an accepted transfer can be reversed' using errcode='23514'; end if;
 if tr.reversed_at is not null then raise exception 'This interspace transfer has already been reversed' using errcode='23505'; end if;

 if not app_private.has_permission('transactions.reverse',tr.source_workspace_id,tr.source_activity_id)
  or not app_private.has_permission('transactions.reverse',tr.destination_workspace_id,tr.destination_activity_id) then
  raise exception 'Reversal permission is required in both workspaces' using errcode='42501'; end if;

 select * into src_original from public.transactions
 where id=tr.source_transaction_id and interspace_transfer_id=tr.id
  and transaction_type='interspace_transfer_out' and status='validated' for update;
 select * into dst_original from public.transactions
 where id=tr.destination_transaction_id and interspace_transfer_id=tr.id
  and transaction_type='interspace_transfer_in' and status='validated' for update;
 if src_original.id is null or dst_original.id is null then
  raise exception 'Both original transfer ledger legs must be validated' using errcode='23514'; end if;

 if exists(select 1 from public.transactions where reversal_of_transaction_id in (src_original.id,dst_original.id)) then
  raise exception 'At least one transfer leg already has a reversal' using errcode='23505'; end if;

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
  reversal_reason=btrim(target_reason),updated_at=now()
 where id=tr.id;

 return jsonb_build_object(
  'transfer_id',tr.id,'status','reversed',
  'source_reversal_transaction_id',src_reversal_id,
  'destination_reversal_transaction_id',dst_reversal_id,
  'fee_reversed',false
 );
exception when others then
 perform set_config('app_private.internal_transaction_write','off',true);
 raise;
end;
$function$;

revoke all on function app_private.reverse_interspace_transfer(uuid,text) from public,anon;
grant execute on function app_private.reverse_interspace_transfer(uuid,text) to authenticated;
