-- Additive supplier directory integration checks; run after the expense lifecycle migration.
select set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000001',false);
insert into auth.users(id) values ('10000000-0000-0000-0000-000000000001');
insert into public.workspaces(id,type,status) values
 ('20000000-0000-0000-0000-000000000001','business','active'),
 ('20000000-0000-0000-0000-000000000002','business','active');

do $supplier_directory_test$
declare created jsonb; updated jsonb; listed jsonb; duplicate jsonb; supplier_id uuid; activity_id uuid := '30000000-0000-0000-0000-000000000001';
begin
  created := public.upsert_business_supplier(
    '20000000-0000-0000-0000-000000000001', null,
    'Atelier Test', 'Services', '+22670000000', 'atelier@example.test', 'Bobo-Dioulasso', 'Fournisseur de test'
  );
  supplier_id := (created->>'id')::uuid;
  if created->>'name' <> 'Atelier Test' then raise exception 'Supplier creation failed'; end if;

  begin
    perform public.upsert_business_supplier(
      '20000000-0000-0000-0000-000000000001', null,
      'Fournisseur invalide', null, null, 'adresse-invalide', null, null
    );
    raise exception 'Invalid supplier email was unexpectedly accepted';
  exception when sqlstate '22023' then null;
  end;

  duplicate := public.upsert_business_supplier(
    '20000000-0000-0000-0000-000000000001', null,
    ' atelier test ', 'Services', null, null, null, null
  );
  if duplicate->>'id' <> supplier_id::text then raise exception 'Normalized duplicate must reuse canonical supplier'; end if;

  updated := public.upsert_business_supplier(
    '20000000-0000-0000-0000-000000000001', supplier_id,
    'Atelier Test SARL', 'Prestations', '+22671000000', 'contact@example.test', 'Bobo-Dioulasso', null
  );
  if updated->>'name' <> 'Atelier Test SARL' then raise exception 'Supplier update failed'; end if;

  begin
    perform public.upsert_business_supplier(
      '20000000-0000-0000-0000-000000000002', supplier_id,
      'Cross Workspace Attempt', null, null, null, null, null
    );
    raise exception 'Cross-workspace supplier update unexpectedly succeeded';
  exception when sqlstate 'P0002' then null;
  end;

  insert into public.business_activities(id, workspace_id, status)
  values (activity_id, '20000000-0000-0000-0000-000000000001', 'active');
  insert into public.financial_accounts(id,workspace_id,workspace_type,activity_id,currency)
  values('50000000-0000-4000-8000-000000000001','20000000-0000-0000-0000-000000000001',
    'business',activity_id,'XOF');

  insert into public.business_expenses(
    workspace_id, workspace_type, activity_id, label, supplier_name, supplier_id,
    category, channel, amount, currency, status, requested_status,
    reservation_account_id, due_date, idempotency_key, created_by
  ) values
    ('20000000-0000-0000-0000-000000000001', 'business', activity_id, 'Achat XOF', 'Atelier Test SARL', supplier_id,
     'Services', 'MANUAL', 12000, 'XOF', 'payable', 'payable', null, null, gen_random_uuid(), '10000000-0000-0000-0000-000000000001'),
    ('20000000-0000-0000-0000-000000000001', 'business', activity_id, 'Achat EUR', 'Atelier Test SARL', supplier_id,
     'Services', 'MANUAL', 25, 'EUR', 'payable', 'payable', null, null, gen_random_uuid(), '10000000-0000-0000-0000-000000000001'),
    ('20000000-0000-0000-0000-000000000001', 'business', activity_id, 'Engagement non dû', 'Atelier Test SARL', supplier_id,
     'Services', 'MANUAL', 9000, 'XOF', 'committed', 'committed',
     '50000000-0000-4000-8000-000000000001', null, gen_random_uuid(), '10000000-0000-0000-0000-000000000001');

  listed := public.list_business_suppliers('20000000-0000-0000-0000-000000000001');
  if not exists (
    select 1 from jsonb_array_elements(listed) item
    where item->>'id' = supplier_id::text
      and item->>'email' = 'contact@example.test'
      and jsonb_typeof(item->'balances') = 'array'
  ) then raise exception 'Supplier listing or derived balances failed'; end if;
  if not exists (
    select 1 from jsonb_array_elements(listed) item,
      jsonb_array_elements(item->'balances') balance
    where item->>'id' = supplier_id::text
      and balance->>'currency' = 'XOF'
      and (balance->>'remaining_amount')::numeric = 12000
  ) or not exists (
    select 1 from jsonb_array_elements(listed) item,
      jsonb_array_elements(item->'balances') balance
    where item->>'id' = supplier_id::text
      and balance->>'currency' = 'EUR'
      and (balance->>'remaining_amount')::numeric = 25
  ) then raise exception 'Supplier balances must be derived and separated by currency'; end if;

  perform public.archive_business_supplier('20000000-0000-0000-0000-000000000001', supplier_id);
  listed := public.list_business_suppliers('20000000-0000-0000-0000-000000000001');
  if exists (select 1 from jsonb_array_elements(listed) item where item->>'id' = supplier_id::text) then
    raise exception 'Archived supplier must not appear in active directory';
  end if;

  insert into public.business_expenses(
    workspace_id, workspace_type, activity_id, label, supplier_name, supplier_id,
    category, channel, amount, currency, status, requested_status,
    reservation_account_id, due_date, idempotency_key, created_by
  ) values (
    '20000000-0000-0000-0000-000000000001', 'business', activity_id, 'Nouvel achat', 'Atelier Test SARL', supplier_id,
    'Services', 'MANUAL', 5, 'USD', 'payable', 'payable', null, null, gen_random_uuid(), '10000000-0000-0000-0000-000000000001'
  );
  listed := public.list_business_suppliers('20000000-0000-0000-0000-000000000001');
  if not exists (select 1 from jsonb_array_elements(listed) item where item->>'id' = supplier_id::text) then
    raise exception 'Creating a new expense must reactivate its archived supplier';
  end if;

  duplicate := public.upsert_business_supplier(
    '20000000-0000-0000-0000-000000000001', null,
    'Atelier Test SARL', 'Prestations', null, null, null, null
  );
  if duplicate->>'id' <> supplier_id::text then raise exception 'Archived supplier should be reactivated instead of duplicated'; end if;

  if has_table_privilege('anon','public.business_suppliers','SELECT')
    or has_table_privilege('anon','public.business_suppliers','INSERT')
    or has_table_privilege('authenticated','public.business_suppliers','SELECT')
    or has_table_privilege('authenticated','public.business_suppliers','INSERT')
    or has_table_privilege('authenticated','public.business_suppliers','UPDATE')
    or has_table_privilege('authenticated','public.business_suppliers','DELETE') then
    raise exception 'Supplier table must not be directly accessible through Data API roles';
  end if;

  if has_function_privilege('anon','public.list_business_suppliers(uuid)','EXECUTE')
    or has_function_privilege('anon','public.upsert_business_supplier(uuid,uuid,text,text,text,text,text,text)','EXECUTE')
    or has_function_privilege('anon','public.archive_business_supplier(uuid,uuid)','EXECUTE') then
    raise exception 'Anonymous supplier RPC execution must be denied';
  end if;
end;
$supplier_directory_test$;

select 'business supplier directory SQL integration tests passed' as result;
