-- CI ONLY: end-to-end live RPC checks on the complete replayed Supabase schema.
-- Uses synthetic Auth identities and an ephemeral local database only.

\set ON_ERROR_STOP on

insert into auth.users(id,email,raw_user_meta_data)
values (
  'a1000000-0000-4000-8000-000000000001',
  'full-schema-rpc@example.invalid',
  '{"display_name":"Full Schema RPC CI"}'::jsonb
);

insert into public.workspaces(id,type,owner_user_id,name,status)
values (
  'a2000000-0000-4000-8000-000000000001',
  'business',
  'a1000000-0000-4000-8000-000000000001',
  'CI Business Workspace',
  'active'
);

insert into public.business_activities(id,workspace_id,name,created_by)
values (
  'a3000000-0000-4000-8000-000000000001',
  'a2000000-0000-4000-8000-000000000001',
  'CI Activity',
  'a1000000-0000-4000-8000-000000000001'
);

set request.jwt.claim.sub = 'a1000000-0000-4000-8000-000000000001';
set role authenticated;

do $full_schema_rpc$
declare
  actor_id constant uuid := 'a1000000-0000-4000-8000-000000000001';
  business_workspace_id constant uuid := 'a2000000-0000-4000-8000-000000000001';
  activity_id constant uuid := 'a3000000-0000-4000-8000-000000000001';
  source_account_id constant uuid := 'a4000000-0000-4000-8000-000000000001';
  destination_account_id constant uuid := 'a4000000-0000-4000-8000-000000000002';
  opening_transaction_id constant uuid := 'a5000000-0000-4000-8000-000000000001';
  ordinary_transaction_id constant uuid := 'a5000000-0000-4000-8000-000000000002';
  personal_workspace_id uuid;
  created jsonb;
  replay jsonb;
  accepted jsonb;
  accepted_replay jsonb;
  reversed jsonb;
  reversed_replay jsonb;
  ordinary_reversal jsonb;
  ordinary_reversal_replay jsonb;
  transfer_id uuid;
  v_reference text;
begin
  if (select auth.uid()) is distinct from actor_id then
    raise exception 'JWT subject did not resolve to the synthetic Auth user';
  end if;

  select id into personal_workspace_id
  from public.workspaces
  where owner_user_id=actor_id and type='personal' and status='active';

  if personal_workspace_id is null then
    raise exception 'Auth provisioning did not create the personal workspace';
  end if;

  insert into public.financial_accounts(
    id,workspace_id,workspace_type,activity_id,name,account_type,currency,created_by
  ) values
    (source_account_id,personal_workspace_id,'personal',null,'CI source cash','cash','XOF',actor_id),
    (destination_account_id,business_workspace_id,'business',activity_id,'CI destination cash','cash','XOF',actor_id);

  insert into public.transactions(
    id,workspace_id,workspace_type,transaction_type,status,amount,currency,
    financial_account_id,created_by
  ) values (
    opening_transaction_id,personal_workspace_id,'personal',
    'opening_balance','draft',1000,'XOF',source_account_id,actor_id
  );

  perform app_private.validate_transaction(opening_transaction_id);

  created := app_private.create_interspace_transfer(
    source_account_id,destination_account_id,
    100,100,null,null,null,null,2,
    'ci-fullschema-001','Full schema interspace transfer test'
  );
  transfer_id := (created->>'transfer_id')::uuid;
  if transfer_id is null or created->>'status' is distinct from 'pending_acceptance' then
    raise exception 'Interspace transfer creation failed: %',created;
  end if;

  replay := app_private.create_interspace_transfer(
    source_account_id,destination_account_id,
    100,100,null,null,null,null,2,
    'ci-fullschema-001','Full schema interspace transfer test'
  );
  if replay->>'transfer_id' is distinct from transfer_id::text
     or replay->>'idempotent_replay' is distinct from 'true' then
    raise exception 'Create idempotency did not return the original transfer';
  end if;

  begin
    perform app_private.create_interspace_transfer(
      source_account_id,destination_account_id,
      101,100,null,null,null,null,2,
      'ci-fullschema-001','Full schema interspace transfer test'
    );
    raise exception 'Expected create payload mismatch to be rejected';
  exception when unique_violation then
    null;
  end;

  accepted := app_private.accept_interspace_transfer(transfer_id);
  accepted_replay := app_private.accept_interspace_transfer(transfer_id);
  if accepted->>'status' is distinct from 'accepted'
     or accepted->>'source_transaction_id' is null
     or accepted->>'destination_transaction_id' is null
     or accepted->>'fee_transaction_id' is null
     or accepted_replay->>'idempotent_replay' is distinct from 'true'
     or accepted->>'source_transaction_id' is distinct from accepted_replay->>'source_transaction_id'
     or accepted->>'destination_transaction_id' is distinct from accepted_replay->>'destination_transaction_id'
     or accepted->>'fee_transaction_id' is distinct from accepted_replay->>'fee_transaction_id' then
    raise exception 'Interspace accept/replay failed: first %, replay %',accepted,accepted_replay;
  end if;

  reversed := app_private.reverse_interspace_transfer(transfer_id,'CI paired correction');
  reversed_replay := app_private.reverse_interspace_transfer(transfer_id,'CI paired correction');
  if reversed->>'status' is distinct from 'reversed'
     or reversed->>'source_reversal_transaction_id' is null
     or reversed->>'destination_reversal_transaction_id' is null
     or reversed->>'fee_reversed' is distinct from 'false'
     or reversed_replay->>'idempotent_replay' is distinct from 'true'
     or reversed->>'source_reversal_transaction_id' is distinct from reversed_replay->>'source_reversal_transaction_id'
     or reversed->>'destination_reversal_transaction_id' is distinct from reversed_replay->>'destination_reversal_transaction_id' then
    raise exception 'Paired reversal/replay failed: first %, replay %',reversed,reversed_replay;
  end if;

  begin
    perform app_private.reverse_interspace_transfer(transfer_id,'Different correction');
    raise exception 'Expected different paired reversal reason to be rejected';
  exception when unique_violation then
    null;
  end;

  insert into public.transactions(
    id,workspace_id,workspace_type,transaction_type,status,amount,currency,
    financial_account_id,created_by
  ) values (
    ordinary_transaction_id,personal_workspace_id,'personal',
    'income','draft',50,'XOF',source_account_id,actor_id
  );
  perform app_private.validate_transaction(ordinary_transaction_id);

  ordinary_reversal := app_private.reverse_transaction(ordinary_transaction_id,'CI ordinary correction');
  ordinary_reversal_replay := app_private.reverse_transaction(ordinary_transaction_id,'CI ordinary correction');
  if ordinary_reversal->>'transaction_id' is null
     or ordinary_reversal_replay->>'idempotent_replay' is distinct from 'true'
     or ordinary_reversal->>'transaction_id' is distinct from ordinary_reversal_replay->>'transaction_id' then
    raise exception 'Ordinary reversal/replay failed: first %, replay %',ordinary_reversal,ordinary_reversal_replay;
  end if;

  begin
    perform app_private.reverse_transaction(ordinary_transaction_id,'Different ordinary correction');
    raise exception 'Expected different ordinary reversal reason to be rejected';
  exception when unique_violation then
    null;
  end;

  select reference into v_reference from public.business_activities where id=activity_id;
  if v_reference is not null then
    raise exception 'Unexpected activity reference column alias in test';
  end if;

  if (select code from public.business_activities where id=activity_id) is distinct from 'ACT-01' then
    raise exception 'Activity code allocator did not assign ACT-01';
  end if;

  if (select reference from public.transactions where id=opening_transaction_id) is null
     or (select reference from public.transactions where id=ordinary_transaction_id) is null
     or (select reference from public.interspace_transfers where id=transfer_id) is null then
    raise exception 'NW/TRF document reference allocation failed';
  end if;

  if not exists (
    select 1 from public.transaction_entries
    where transaction_id=opening_transaction_id and amount=1000 and entry_role='opening_balance'
  ) then
    raise exception 'Opening balance was not posted to the immutable ledger';
  end if;
end;
$full_schema_rpc$;

reset role;
reset request.jwt.claim.sub;

select 'PASS: full-schema create, accept, validate, paired reversal, ordinary reversal and idempotent replays' as result;
