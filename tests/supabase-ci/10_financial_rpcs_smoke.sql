-- CI ONLY. Runs only after the draft schema and RPC scripts on an
-- ephemeral PostgreSQL 18 service container.
\set ON_ERROR_STOP on

insert into auth.users (id, email) values
  ('10000000-0000-4000-8000-000000000001', 'owner@nka-wari.invalid'),
  ('10000000-0000-4000-8000-000000000002', 'other@nka-wari.invalid');

insert into public.personal_spaces (id, owner_user_id, label)
values
  ('20000000-0000-4000-8000-000000000001',
   '10000000-0000-4000-8000-000000000001', 'CI personal space');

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
   'CI cash target', 'CASH', 'XOF');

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

  -- No client-side direct journal mutation privileges.
  if has_table_privilege('authenticated', 'public.transactions', 'INSERT')
     or has_table_privilege('authenticated', 'public.transactions', 'UPDATE')
     or has_table_privilege('authenticated', 'public.transactions', 'DELETE') then
    raise exception 'authenticated unexpectedly has direct transaction DML privileges.';
  end if;
end
$tests$;

reset role;
select 'PostgreSQL 18 financial RPC smoke tests passed' as result;
