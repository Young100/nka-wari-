-- CI ONLY: functional and ACL checks for ordered account locking.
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

select 'PASS: ordered account-lock helper functional and ACL checks' as result;
