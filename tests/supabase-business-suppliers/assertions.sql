-- Additive supplier directory integration checks; run after the expense lifecycle migration.
select set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000001',false);
insert into auth.users(id) values ('10000000-0000-0000-0000-000000000001');
insert into public.workspaces(id,type,status) values
 ('20000000-0000-0000-0000-000000000001','business','active'),
 ('20000000-0000-0000-0000-000000000002','business','active');

do $supplier_directory_test$
declare created jsonb; updated jsonb; listed jsonb; duplicate jsonb; supplier_id uuid;
begin
  created := public.upsert_business_supplier(
    '20000000-0000-0000-0000-000000000001', null,
    'Atelier Test', 'Services', '+22670000000', 'atelier@example.test', 'Bobo-Dioulasso', 'Fournisseur de test'
  );
  supplier_id := (created->>'id')::uuid;
  if created->>'name' <> 'Atelier Test' then raise exception 'Supplier creation failed'; end if;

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

  listed := public.list_business_suppliers('20000000-0000-0000-0000-000000000001');
  if not exists (
    select 1 from jsonb_array_elements(listed) item
    where item->>'id' = supplier_id::text
      and item->>'email' = 'contact@example.test'
      and jsonb_typeof(item->'balances') = 'array'
  ) then raise exception 'Supplier listing or derived balances failed'; end if;

  perform public.archive_business_supplier('20000000-0000-0000-0000-000000000001', supplier_id);
  listed := public.list_business_suppliers('20000000-0000-0000-0000-000000000001');
  if exists (select 1 from jsonb_array_elements(listed) item where item->>'id' = supplier_id::text) then
    raise exception 'Archived supplier must not appear in active directory';
  end if;

  duplicate := public.upsert_business_supplier(
    '20000000-0000-0000-0000-000000000001', null,
    'Atelier Test SARL', 'Prestations', null, null, null, null
  );
  if duplicate->>'id' <> supplier_id::text then raise exception 'Archived supplier should be reactivated instead of duplicated'; end if;

  if has_function_privilege('anon','public.list_business_suppliers(uuid)','EXECUTE')
    or has_function_privilege('anon','public.upsert_business_supplier(uuid,uuid,text,text,text,text,text,text)','EXECUTE')
    or has_function_privilege('anon','public.archive_business_supplier(uuid,uuid)','EXECUTE') then
    raise exception 'Anonymous supplier RPC execution must be denied';
  end if;
end;
$supplier_directory_test$;

select 'business supplier directory SQL integration tests passed' as result;
