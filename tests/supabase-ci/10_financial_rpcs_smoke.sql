-- CI ONLY. Runs only after the draft schema and RPC scripts on an
-- ephemeral PostgreSQL 18 service container.
\set ON_ERROR_STOP on

insert into auth.users (id, email, raw_user_meta_data) values
  ('10000000-0000-4000-8000-000000000001', 'owner@nka-wari.invalid', '{}'::jsonb),
  ('10000000-0000-4000-8000-000000000002', 'other@nka-wari.invalid', '{}'::jsonb),
  ('10000000-0000-4000-8000-000000000003', 'reader@nka-wari.invalid', '{}'::jsonb),
  ('10000000-0000-4000-8000-000000000004', 'writer@nka-wari.invalid', '{}'::jsonb),
  ('10000000-0000-4000-8000-000000000005', 'denied@nka-wari.invalid', '{}'::jsonb),
  ('10000000-0000-4000-8000-000000000006', 'suspended@nka-wari.invalid', '{}'::jsonb),
  ('10000000-0000-4000-8000-000000000007', 'outsider@nka-wari.invalid', '{}'::jsonb);

insert into public.personal_spaces (id, owner_user_id, label)
values
  ('20000000-0000-4000-8000-000000000001',
   '10000000-0000-4000-8000-000000000001', 'CI personal space'),
  ('20000000-0000-4000-8000-000000000002',
   '10000000-0000-4000-8000-000000000002', 'CI foreign personal space');

insert into public.financial_accounts (
  id, owner_user_id, personal_space_id, name, account_kind, currency
) values
  ('30000000-0000-4000-8000-000000000001',
   '10000000-0000-4000-8000-000000000001',
   '20000000-0000-4000-8000-000000000001',
   'CI cash source', 'CASH', 'XOF'),
  ('30000000-0000-4000-8000-000000000002',
   '10000000-0000-4000-8000-000000000001',
   '20000000-0000-4000-8000-000000000001',
   'CI cash target', 'CASH', 'XOF'),
  ('30000000-0000-4000-8000-000000000003',
   '10000000-0000-4000-8000-000000000001',
   '20000000-0000-4000-8000-000000000001',
   'CI EUR account', 'BANK', 'EUR'),
  ('30000000-0000-4000-8000-000000000004',
   '10000000-0000-4000-8000-000000000002',
   '20000000-0000-4000-8000-000000000002',
   'CI foreign account', 'CASH', 'XOF');

-- Business workspace and collaborator fixtures.
insert into public.business_spaces (id, owner_user_id, name, primary_currency)
values ('21000000-0000-4000-8000-000000000001',
        '10000000-0000-4000-8000-000000000001', 'CI business space', 'XOF');
insert into public.activities (id, business_space_id, code, name, sector)
values ('22000000-0000-4000-8000-000000000001',
        '21000000-0000-4000-8000-000000000001', 'MAIN', 'Main activity', 'TEST');
insert into public.financial_accounts (
  id, owner_user_id, business_space_id, activity_id, name, account_kind, currency
) values (
  '30000000-0000-4000-8000-000000000005',
  '10000000-0000-4000-8000-000000000001',
  '21000000-0000-4000-8000-000000000001',
  '22000000-0000-4000-8000-000000000001',
  'CI business account', 'BANK', 'XOF'
);
insert into public.workspace_members (id, business_space_id, user_id, role, status, invited_by)
values
 ('23000000-0000-4000-8000-000000000003','21000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000003','MEMBER','INVITED','10000000-0000-4000-8000-000000000001'),
 ('23000000-0000-4000-8000-000000000004','21000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000004','MEMBER','INVITED','10000000-0000-4000-8000-000000000001'),
 ('23000000-0000-4000-8000-000000000005','21000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000005','MEMBER','INVITED','10000000-0000-4000-8000-000000000001'),
 ('23000000-0000-4000-8000-000000000006','21000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000006','MEMBER','SUSPENDED','10000000-0000-4000-8000-000000000001');
insert into public.workspace_member_permissions (membership_id, permission_key, effect)
values
 ('23000000-0000-4000-8000-000000000003','space.read','ALLOW'),
 ('23000000-0000-4000-8000-000000000003','accounts.read','ALLOW'),
 ('23000000-0000-4000-8000-000000000003','ledger.read','ALLOW'),
 ('23000000-0000-4000-8000-000000000004','space.read','ALLOW'),
 ('23000000-0000-4000-8000-000000000004','accounts.read','ALLOW'),
 ('23000000-0000-4000-8000-000000000004','ledger.read','ALLOW'),
 ('23000000-0000-4000-8000-000000000004','ledger.write','ALLOW'),
 ('23000000-0000-4000-8000-000000000005','space.read','ALLOW'),
 ('23000000-0000-4000-8000-000000000005','ledger.read','ALLOW'),
 ('23000000-0000-4000-8000-000000000005','ledger.write','DENY'),
 ('23000000-0000-4000-8000-000000000006','space.read','ALLOW'),
 ('23000000-0000-4000-8000-000000000006','accounts.read','ALLOW'),
 ('23000000-0000-4000-8000-000000000006','ledger.read','ALLOW'),
 ('23000000-0000-4000-8000-000000000006','ledger.write','ALLOW');

-- The transaction's activity must exactly match its account, including NULL.
do $activity_scope$
begin
  begin
    insert into public.transactions (
      owner_user_id, created_by_user_id, account_id, business_space_id,
      direction, entry_kind, amount, currency, category, label, channel,
      idempotency_key, occurred_at
    ) values (
      '10000000-0000-4000-8000-000000000001',
      '10000000-0000-4000-8000-000000000001',
      '30000000-0000-4000-8000-000000000005',
      '21000000-0000-4000-8000-000000000001',
      'CREDIT', 'INCOME', 1, 'XOF', 'TEST', 'Missing activity', 'MANUAL',
      'ci-missing-activity-0001', now()
    );
    raise exception 'Transaction with a mismatched account activity was accepted.';
  exception when check_violation then null;
  end;
end
$activity_scope$;

-- Seed one foreign journal row as the migration/test owner. The authenticated
-- owner below must not be able to see it through the transactions RLS policy.
insert into public.transactions (
  owner_user_id, created_by_user_id, account_id, personal_space_id,
  direction, entry_kind, amount, currency, category, label, channel,
  idempotency_key, occurred_at
) values (
  '10000000-0000-4000-8000-000000000002',
  '10000000-0000-4000-8000-000000000002',
  '30000000-0000-4000-8000-000000000004',
  '20000000-0000-4000-8000-000000000002',
  'CREDIT', 'INCOME', 99, 'XOF', 'TEST', 'Foreign seed', 'MANUAL',
  'ci-foreign-seed-0001', '2026-12-19T11:00:00Z'
);

set role authenticated;
select set_config(
  'request.jwt.claim.sub',
  '10000000-0000-4000-8000-000000000001',
  false
);

do $tests$
declare
  v_income_id uuid;
  v_income_retry_id uuid;
  v_transfer_id uuid;
  v_transfer_retry_id uuid;
  v_compensation_id uuid;
  v_count integer;
begin
  -- RLS: the authenticated owner sees their account, not another owner's.
  select count(*) into v_count
  from public.financial_accounts
  where id = '30000000-0000-4000-8000-000000000004';
  if v_count <> 0 then
    raise exception 'RLS exposed a financial account owned by another user.';
  end if;

  select count(*) into v_count
  from public.transactions
  where idempotency_key = 'ci-foreign-seed-0001';
  if v_count <> 0 then
    raise exception 'RLS exposed another owner''s journal entry.';
  end if;

  -- Manual income + idempotent replay.
  v_income_id := public.create_manual_transaction(
    '30000000-0000-4000-8000-000000000001',
    'INCOME', 1250, 'XOF', 'VENTE', 'Test income', 'MANUAL',
    '2026-12-19T12:00:00Z', 'ci-income-key-0001'
  );
  v_income_retry_id := public.create_manual_transaction(
    '30000000-0000-4000-8000-000000000001',
    'INCOME', 1250, 'XOF', 'VENTE', 'Test income', 'MANUAL',
    '2026-12-19T12:00:00Z', 'ci-income-key-0001'
  );
  if v_income_id <> v_income_retry_id then
    raise exception 'Manual transaction idempotency replay returned a different UUID.';
  end if;

  select count(*) into v_count
  from public.transactions
  where id = v_income_id and direction = 'CREDIT'
    and owner_user_id = auth.uid() and created_by_user_id = auth.uid();
  if v_count <> 1 then
    raise exception 'Manual income did not create exactly one correctly attributed CREDIT.';
  end if;

  -- Reusing the same key with a different payload must fail.
  begin
    perform public.create_manual_transaction(
      '30000000-0000-4000-8000-000000000001',
      'INCOME', 1251, 'XOF', 'VENTE', 'Changed payload', 'MANUAL',
      '2026-12-19T12:00:00Z', 'ci-income-key-0001'
    );
    raise exception 'Expected idempotency payload conflict was not raised.';
  exception when sqlstate '22023' then
    null;
  end;

  -- XOF transfers also reject fractional francs.
  begin
    perform public.create_transfer(
      '30000000-0000-4000-8000-000000000001',
      '30000000-0000-4000-8000-000000000002',
      10.50, 'XOF', 'Fractional XOF transfer', now(),
      'ci-fractional-xof-transfer-0001'
    );
    raise exception 'Fractional XOF transfer was unexpectedly accepted.';
  exception when sqlstate '22023' then null;
  end;

  -- XOF is integer-valued; EUR/USD retain cent precision.
  begin
    perform public.create_manual_transaction(
      '30000000-0000-4000-8000-000000000001',
      'EXPENSE', 10.50, 'XOF', 'TEST', 'Fractional XOF', 'MANUAL',
      '2026-12-19T12:02:30Z', 'ci-fractional-xof-0001'
    );
    raise exception 'Fractional XOF manual amount was unexpectedly accepted.';
  exception when sqlstate '22023' then null;
  end;

  v_income_retry_id := public.create_manual_transaction(
    '30000000-0000-4000-8000-000000000003',
    'INCOME', 10.50, 'EUR', 'TEST', 'Fractional EUR', 'MANUAL',
    '2026-12-19T12:02:45Z', 'ci-fractional-eur-0001'
  );

  -- Invalid amount, currency mismatch and cross-owner account access fail closed.
  begin
    perform public.create_manual_transaction(
      '30000000-0000-4000-8000-000000000001',
      'EXPENSE', 0, 'XOF', 'TEST', 'Zero amount', 'MANUAL',
      '2026-12-19T12:02:00Z', 'ci-zero-amount-0001'
    );
    raise exception 'Zero amount was unexpectedly accepted.';
  exception when sqlstate '22023' then
    null;
  end;

  begin
    perform public.create_manual_transaction(
      '30000000-0000-4000-8000-000000000001',
      'EXPENSE', 10, 'EUR', 'TEST', 'Wrong currency', 'MANUAL',
      '2026-12-19T12:03:00Z', 'ci-wrong-currency-0001'
    );
    raise exception 'Account currency mismatch was unexpectedly accepted.';
  exception when sqlstate '22023' then
    null;
  end;

  begin
    perform public.create_manual_transaction(
      '30000000-0000-4000-8000-000000000004',
      'INCOME', 10, 'XOF', 'TEST', 'Foreign account', 'MANUAL',
      '2026-12-19T12:04:00Z', 'ci-foreign-account-0001'
    );
    raise exception 'Cross-owner account write was unexpectedly accepted.';
  exception when sqlstate '42501' then
    null;
  end;

  -- Atomic transfer creates exactly one DEBIT and one CREDIT.
  v_transfer_id := public.create_transfer(
    '30000000-0000-4000-8000-000000000001',
    '30000000-0000-4000-8000-000000000002',
    500, 'XOF', 'CI transfer', '2026-12-19T12:01:00Z',
    'ci-transfer-key-0001'
  );
  v_transfer_retry_id := public.create_transfer(
    '30000000-0000-4000-8000-000000000001',
    '30000000-0000-4000-8000-000000000002',
    500, 'XOF', 'CI transfer', '2026-12-19T12:01:00Z',
    'ci-transfer-key-0001'
  );
  if v_transfer_id <> v_transfer_retry_id then
    raise exception 'Transfer idempotency replay returned a different UUID.';
  end if;

  select count(*) into v_count
  from public.transactions
  where transfer_id = v_transfer_id;
  if v_count <> 2 then
    raise exception 'Transfer must have exactly two journal legs; found %.', v_count;
  end if;

  select count(*) into v_count
  from public.transactions
  where transfer_id = v_transfer_id
    and ((direction = 'DEBIT' and account_id = '30000000-0000-4000-8000-000000000001')
      or (direction = 'CREDIT' and account_id = '30000000-0000-4000-8000-000000000002'));
  if v_count <> 2 then
    raise exception 'Transfer legs do not match source DEBIT and target CREDIT.';
  end if;

  -- Invalid transfers: same account, mixed currencies and different owners.
  begin
    perform public.create_transfer(
      '30000000-0000-4000-8000-000000000001',
      '30000000-0000-4000-8000-000000000001',
      5, 'XOF', 'Same account', '2026-12-19T12:05:00Z',
      'ci-same-account-0001'
    );
    raise exception 'Transfer to the same account was unexpectedly accepted.';
  exception when sqlstate '22023' then
    null;
  end;

  begin
    perform public.create_transfer(
      '30000000-0000-4000-8000-000000000001',
      '30000000-0000-4000-8000-000000000003',
      5, 'XOF', 'Mixed currency', '2026-12-19T12:06:00Z',
      'ci-mixed-currency-0001'
    );
    raise exception 'Mixed-currency transfer was unexpectedly accepted.';
  exception when sqlstate '22023' then
    null;
  end;

  begin
    perform public.create_transfer(
      '30000000-0000-4000-8000-000000000001',
      '30000000-0000-4000-8000-000000000004',
      5, 'XOF', 'Foreign owner', '2026-12-19T12:07:00Z',
      'ci-foreign-owner-transfer-0001'
    );
    raise exception 'Cross-owner transfer was unexpectedly accepted.';
  exception when sqlstate '42501' then
    null;
  end;

  -- Compensate the original income; original remains unchanged.
  v_compensation_id := public.compensate_transaction(
    v_income_id, 'CI correction', 'ci-comp-key-0001'
  );

  select count(*) into v_count
  from public.transactions
  where id = v_compensation_id
    and entry_kind = 'COMPENSATION'
    and direction = 'DEBIT'
    and reversal_of_id = v_income_id;
  if v_count <> 1 then
    raise exception 'Compensation entry was not created with inverse direction.';
  end if;

  select count(*) into v_count
  from public.transactions
  where id = v_income_id and direction = 'CREDIT'
    and entry_kind = 'INCOME';
  if v_count <> 1 then
    raise exception 'Original transaction was modified or removed.';
  end if;

  -- A second compensation with a new key must be rejected.
  begin
    perform public.compensate_transaction(
      v_income_id, 'Duplicate correction', 'ci-comp-key-0002'
    );
    raise exception 'Duplicate compensation was unexpectedly accepted.';
  exception when sqlstate '23505' then
    null;
  end;

  -- Transfer legs cannot be compensated by the single-entry RPC.
  begin
    perform public.compensate_transaction(
      (select id from public.transactions
       where transfer_id = v_transfer_id and direction = 'DEBIT'),
      'Attempt transfer-leg correction', 'ci-transfer-comp-0001'
    );
    raise exception 'Transfer-leg compensation was unexpectedly accepted.';
  exception when sqlstate '22023' then
    null;
  end;

  -- Client privileges: no direct journal/idempotency mutation or helper access.
  if has_table_privilege('authenticated', 'public.transactions', 'INSERT')
     or has_table_privilege('authenticated', 'public.transactions', 'UPDATE')
     or has_table_privilege('authenticated', 'public.transactions', 'DELETE') then
    raise exception 'authenticated unexpectedly has direct transaction DML privileges.';
  end if;

  if has_table_privilege('authenticated', 'public.financial_idempotency_keys', 'SELECT')
     or has_table_privilege('authenticated', 'public.financial_idempotency_keys', 'INSERT')
     or has_table_privilege('authenticated', 'public.financial_idempotency_keys', 'UPDATE')
     or has_table_privilege('authenticated', 'public.financial_idempotency_keys', 'DELETE') then
    raise exception 'authenticated unexpectedly has direct idempotency-table privileges.';
  end if;

  if has_function_privilege(
       'anon',
       'public.create_manual_transaction(uuid,text,numeric,text,text,text,text,timestamptz,text)',
       'EXECUTE'
     )
     or has_function_privilege(
       'anon',
       'public.create_transfer(uuid,uuid,numeric,text,text,timestamptz,text)',
       'EXECUTE'
     )
     or has_function_privilege(
       'anon',
       'public.compensate_transaction(uuid,text,text)',
       'EXECUTE'
     ) then
    raise exception 'anon unexpectedly has execute privileges on financial RPCs.';
  end if;

  if has_function_privilege(
       'authenticated', 'public.can_write_financial_account(uuid)', 'EXECUTE'
     ) then
    raise exception 'authenticated unexpectedly has execute privilege on the private account helper.';
  end if;

  if has_function_privilege(
       'anon', 'public.has_business_space_permission(uuid,text)', 'EXECUTE'
     ) then
    raise exception 'anon unexpectedly has execute privilege on the business permission helper.';
  end if;

  if not has_function_privilege(
       'authenticated', 'public.has_business_space_permission(uuid,text)', 'EXECUTE'
     )
     or not has_function_privilege(
       'authenticated', 'public.can_read_transfer(uuid,uuid,uuid)', 'EXECUTE'
     ) then
    raise exception 'Authenticated users are missing required RLS helper execution privileges.';
  end if;

  if has_function_privilege(
       'anon', 'public.can_read_transfer(uuid,uuid,uuid)', 'EXECUTE'
     )
     or has_function_privilege(
       'authenticated', 'public.assert_transfer_has_two_legs()', 'EXECUTE'
     )
     or has_function_privilege(
       'anon', 'public.assert_transfer_has_two_legs()', 'EXECUTE'
     ) then
    raise exception 'A private transfer helper has unexpected client EXECUTE privileges.';
  end if;

  if exists (
    select 1
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prosecdef
      and p.proname in (
        'has_business_space_permission',
        'can_read_transfer',
        'can_write_financial_account',
        'assert_transfer_has_two_legs',
        'create_manual_transaction',
        'create_transfer',
        'compensate_transaction'
      )
      and coalesce(array_to_string(p.proconfig, ','), '') not like '%search_path=pg_catalog, pg_temp%'
  ) then
    raise exception 'A SECURITY DEFINER function does not pin search_path to pg_catalog.';
  end if;
end
$tests$;

reset role;

-- A manager cannot directly activate an invitee or insert an ACTIVE membership.
set role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000001',false);
do $manager_invite$
begin
  begin
    update public.workspace_members set status='ACTIVE'
    where id='23000000-0000-4000-8000-000000000006';
    raise exception 'Manager reactivated a suspended membership.';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.workspace_members (business_space_id,user_id,role,status,invited_by)
    values ('21000000-0000-4000-8000-000000000001',
            '10000000-0000-4000-8000-000000000007','MEMBER','ACTIVE',auth.uid());
    raise exception 'Manager directly activated a new member.';
  exception when insufficient_privilege then null;
  end;
end
$manager_invite$;
reset role;

-- Reader accepts invitation, sees business account, but cannot write.
set role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000003',false);
update public.workspace_members set status='ACTIVE'
where id='23000000-0000-4000-8000-000000000003';
do $reader_tests$
declare v_count integer;
begin
  select count(*) into v_count from public.financial_accounts
  where id='30000000-0000-4000-8000-000000000005';
  if v_count <> 1 then raise exception 'Active reader cannot read business account.'; end if;
  begin
    perform public.create_manual_transaction('30000000-0000-4000-8000-000000000005',
      'INCOME',10,'XOF','TEST','Reader write','MANUAL',now(),'ci-reader-write-0001');
    raise exception 'Read-only member unexpectedly wrote.';
  exception when insufficient_privilege then null;
  end;
end
$reader_tests$;
reset role;

-- Writer accepts and creates a ledger entry with actor/owner attribution preserved.
set role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000004',false);
update public.workspace_members set status='ACTIVE'
where id='23000000-0000-4000-8000-000000000004';
do $writer_tests$
declare v_id uuid; v_count integer;
begin
  v_id := public.create_manual_transaction('30000000-0000-4000-8000-000000000005',
    'INCOME',125,'XOF','TEST','Writer transaction','MANUAL',now(),'ci-writer-write-0001');
  select count(*) into v_count from public.transactions
  where id=v_id and owner_user_id='10000000-0000-4000-8000-000000000001'
    and created_by_user_id=auth.uid();
  if v_count <> 1 then raise exception 'Collaborator actor/owner attribution is incorrect.'; end if;
end
$writer_tests$;
reset role;

-- Explicit DENY blocks ledger.write; suspended and external identities see no account.
set role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000005',false);
update public.workspace_members set status='ACTIVE'
where id='23000000-0000-4000-8000-000000000005';
do $deny_tests$
declare v_count integer;
begin
  select count(*) into v_count from public.financial_accounts
  where id='30000000-0000-4000-8000-000000000005';
  if v_count <> 0 then raise exception 'DENY member should not read business account.'; end if;
  begin
    perform public.create_manual_transaction('30000000-0000-4000-8000-000000000005',
      'INCOME',10,'XOF','TEST','Denied writer','MANUAL',now(),'ci-denied-write-0001');
    raise exception 'Explicit DENY did not block ledger.write.';
  exception when insufficient_privilege then null;
  end;
end
$deny_tests$;
reset role;

set role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000006',false);
do $suspended_tests$
declare v_count integer;
begin
  select count(*) into v_count from public.financial_accounts
  where id='30000000-0000-4000-8000-000000000005';
  if v_count <> 0 then raise exception 'Suspended member must not read business account.'; end if;
end
$suspended_tests$;
reset role;

set role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000007',false);
do $outsider_tests$
declare v_count integer;
begin
  select count(*) into v_count from public.financial_accounts
  where id='30000000-0000-4000-8000-000000000005';
  if v_count <> 0 then raise exception 'External user must not read business account.'; end if;
end
$outsider_tests$;
reset role;

-- Owner cannot rewrite account scope or currency after creation.
set role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000001',false);
do $account_immutability$
begin
  begin
    update public.financial_accounts
    set personal_space_id='20000000-0000-4000-8000-000000000001',
        business_space_id=null, activity_id=null
    where id='30000000-0000-4000-8000-000000000005';
    raise exception 'Account scope mutation unexpectedly succeeded.';
  exception when sqlstate '55000' then null;
  end;
  begin
    update public.financial_accounts set currency='EUR'
    where id='30000000-0000-4000-8000-000000000005';
    raise exception 'Account currency mutation unexpectedly succeeded.';
  exception when sqlstate '55000' then null;
  end;
end
$account_immutability$;
reset role;

select 'PostgreSQL 18 financial RPC, collaborator RLS and immutable-scope tests passed' as result;
