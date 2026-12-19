-- CI ONLY: functional and ACL checks after compiling all five live RPC drafts.
\set ON_ERROR_STOP on

select app_private.lock_financial_accounts_in_order(array[
 '30000000-0000-4000-8000-000000000002'::uuid,
 '30000000-0000-4000-8000-000000000001'::uuid,
 '30000000-0000-4000-8000-000000000002'::uuid
]);

do $assert_missing_account$
begin
 begin
  perform app_private.lock_financial_accounts_in_order(array[
   '30000000-0000-4000-8000-000000000001'::uuid,
   '30000000-0000-4000-8000-000000000099'::uuid
  ]);
  raise exception 'Expected missing account rejection';
 exception when sqlstate 'P0002' then null;
 end;
end;
$assert_missing_account$;

do $assert_acl$
begin
 if pg_catalog.has_function_privilege('anon','app_private.lock_financial_accounts_in_order(uuid[])','EXECUTE')
  or pg_catalog.has_function_privilege('authenticated','app_private.lock_financial_accounts_in_order(uuid[])','EXECUTE')
  or pg_catalog.has_function_privilege('service_role','app_private.lock_financial_accounts_in_order(uuid[])','EXECUTE') then
  raise exception 'Ordered account-lock helper is executable by a client/service role';
 end if;
 if not pg_catalog.has_function_privilege(current_user,'app_private.lock_financial_accounts_in_order(uuid[])','EXECUTE') then
  raise exception 'Database owner cannot execute ordered account-lock helper';
 end if;
end;
$assert_acl$;

do $assert_rpc_compile$
begin
 if to_regprocedure('app_private.create_interspace_transfer(uuid,uuid,numeric,numeric,numeric,text,text,timestamp with time zone,numeric,text,text)') is null
  or to_regprocedure('app_private.accept_interspace_transfer(uuid)') is null
  or to_regprocedure('app_private.validate_transaction(uuid)') is null
  or to_regprocedure('app_private.reverse_interspace_transfer(uuid,text)') is null
  or to_regprocedure('app_private.reverse_transaction(uuid,text)') is null then
  raise exception 'One or more live RPC definitions did not compile';
 end if;
 if not (select prosecdef from pg_proc where oid='app_private.create_interspace_transfer(uuid,uuid,numeric,numeric,numeric,text,text,timestamp with time zone,numeric,text,text)'::regprocedure) then
  raise exception 'create_interspace_transfer must remain SECURITY DEFINER';
 end if;
end;
$assert_rpc_compile$;

do $assert_idempotency_constraint$
begin
 if not (select attnotnull from pg_attribute
  where attrelid='public.interspace_transfers'::regclass and attname='idempotency_key' and not attisdropped) then
  raise exception 'idempotency_key must be NOT NULL after draft migration';
 end if;
 if not exists(select 1 from pg_constraint
  where conrelid='public.interspace_transfers'::regclass
   and conname='interspace_transfers_idempotency_key_check') then
  raise exception 'idempotency key constraint missing after draft migration';
 end if;
end;
$assert_idempotency_constraint$;

do $assert_idempotency_key_values$
begin
 begin
  insert into public.interspace_transfers(id,idempotency_key,reference)
  values('60000000-0000-4000-8000-000000000001',null,'TRF-CI-NULL');
  raise exception 'Expected NULL idempotency key rejection';
 exception when not_null_violation then null;
 end;
 begin
  insert into public.interspace_transfers(id,idempotency_key,reference)
  values('60000000-0000-4000-8000-000000000002',repeat('x',129),'TRF-CI-LONG');
  raise exception 'Expected overlong idempotency key rejection';
 exception when check_violation then null;
 end;
 begin
  insert into public.interspace_transfers(id,idempotency_key,reference)
  values('60000000-0000-4000-8000-000000000003',' padded ','TRF-CI-PAD');
  raise exception 'Expected padded idempotency key rejection';
 exception when check_violation then null;
 end;
 insert into public.interspace_transfers(id,idempotency_key,reference)
 values('60000000-0000-4000-8000-000000000004','x','TRF-CI-ONE'),
       ('60000000-0000-4000-8000-000000000005',repeat('y',128),'TRF-CI-128');
end;
$assert_idempotency_key_values$;

do $assert_entry_account_set$
declare ids uuid[];
begin
 select array_agg(distinct financial_account_id order by financial_account_id)
 into ids from public.transaction_entries
 where transaction_id in (
  '40000000-0000-4000-8000-000000000001',
  '40000000-0000-4000-8000-000000000002'
 );
 if cardinality(ids)<>3 then
  raise exception 'Fixture must exercise a multi-account reversal lock set';
 end if;
 perform app_private.lock_financial_accounts_in_order(ids);
end;
$assert_entry_account_set$;

select 'PASS: all five live RPC drafts compiled; helper ACL and idempotency schema checks passed' as result;
