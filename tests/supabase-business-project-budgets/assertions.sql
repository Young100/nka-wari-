-- Isolated integration tests for persistent project budgets.
select set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000001',false);
insert into auth.users(id) values
 ('10000000-0000-0000-0000-000000000001'),
 ('10000000-0000-0000-0000-000000000002');
insert into public.workspaces(id,type,status) values
 ('20000000-0000-0000-0000-000000000001','business','active'),
 ('20000000-0000-0000-0000-000000000002','business','active');
insert into public.business_activities(id,workspace_id,status) values
 ('30000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001','active'),
 ('30000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000001','active'),
 ('30000000-0000-0000-0000-000000000003','20000000-0000-0000-0000-000000000002','active');
insert into public.business_suppliers(workspace_id,workspace_type,name,normalized_name,created_by)
values ('20000000-0000-0000-0000-000000000001','business','Fournisseur test','fournisseur test',
 '10000000-0000-0000-0000-000000000001');

do $project_budget_test$
declare
  created jsonb;
  replay jsonb;
  listed jsonb;
  v_budget_id uuid;
  line_id uuid;
  expense_id uuid;
  supplier_id uuid;
  second_budget jsonb;
  collision_budget jsonb;
  second_budget_id uuid;
  second_line_id uuid;
  transport_line_id uuid;
begin
  select id into supplier_id from public.business_suppliers
    where workspace_id='20000000-0000-0000-0000-000000000001';
  created:=public.upsert_business_project_budget(
    '20000000-0000-0000-0000-000000000001',
    '30000000-0000-0000-0000-000000000001',
    null,'Projet Alpha','Client test','XOF','active',
    '[{"label":"Matières premières","allocated_amount":100000,"sort_order":0},
      {"label":"Transport","allocated_amount":25000,"sort_order":1}]'::jsonb,
    '40000000-0000-0000-0000-000000000001'
  );
  v_budget_id:=(created->>'id')::uuid;
  if created->>'saved'<>'true' then raise exception 'Budget create failed'; end if;
  replay:=public.upsert_business_project_budget(
    '20000000-0000-0000-0000-000000000001',
    '30000000-0000-0000-0000-000000000001',
    null,'Projet Alpha','Client test','XOF','active',
    '[{"label":"Matières premières","allocated_amount":100000,"sort_order":0},
      {"label":"Transport","allocated_amount":25000,"sort_order":1}]'::jsonb,
    '40000000-0000-0000-0000-000000000001'
  );
  if replay->>'idempotent_replay'<>'true' or replay->>'id'<>v_budget_id::text then
    raise exception 'Budget upsert idempotent replay failed';
  end if;

  collision_budget:=public.upsert_business_project_budget(
    '20000000-0000-0000-0000-000000000001',
    '30000000-0000-0000-0000-000000000001',
    null,'A|B','C','XOF','active',
    '[{"label":"Collision test","allocated_amount":10}]'::jsonb,
    '40000000-0000-0000-0000-000000000006'
  );
  begin
    perform public.upsert_business_project_budget(
      '20000000-0000-0000-0000-000000000001',
      '30000000-0000-0000-0000-000000000001',
      null,'A','B|C','XOF','active',
      '[{"label":"Collision test","allocated_amount":10}]'::jsonb,
      '40000000-0000-0000-0000-000000000006'
    );
    raise exception 'Idempotency fingerprint delimiter collision unexpectedly succeeded';
  exception when sqlstate '23505' then null;
  end;

  begin
    perform public.upsert_business_project_budget(
      '20000000-0000-0000-0000-000000000001',
      '30000000-0000-0000-0000-000000000001',
      null,'Null currency','Client',null,'active',
      '[{"label":"Invalid","allocated_amount":10}]'::jsonb,
      '40000000-0000-0000-0000-000000000007'
    );
    raise exception 'Null project budget currency unexpectedly accepted';
  exception when sqlstate '22023' then null;
  end;
  begin
    perform public.upsert_business_project_budget(
      '20000000-0000-0000-0000-000000000001',
      '30000000-0000-0000-0000-000000000001',
      null,'Null status','Client','XOF',null,
      '[{"label":"Invalid","allocated_amount":10}]'::jsonb,
      '40000000-0000-0000-0000-000000000008'
    );
    raise exception 'Null project budget status unexpectedly accepted';
  exception when sqlstate '22023' then null;
  end;

  select l.id into line_id from public.business_project_budget_lines l
    where l.budget_id=v_budget_id and l.label='Matières premières';
  insert into public.business_expenses(
    workspace_id,workspace_type,activity_id,label,supplier_name,supplier_id,category,channel,
    amount,currency,status,requested_status,reservation_account_id,due_date,idempotency_key,created_by,
    project_budget_id,project_budget_line_id
  ) values (
    '20000000-0000-0000-0000-000000000001','business',
    '30000000-0000-0000-0000-000000000001','Achat test','Fournisseur test',supplier_id,
    'Achats','MANUAL',30000,'XOF','payable','payable',null,null,
    '50000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001',
    null,null
  ) returning id into expense_id;

  perform public.set_business_expense_project_budget(
    expense_id,v_budget_id,line_id,'60000000-0000-0000-0000-000000000001'
  );
  replay:=public.set_business_expense_project_budget(
    expense_id,v_budget_id,line_id,'60000000-0000-0000-0000-000000000001'
  );
  if replay->>'idempotent_replay'<>'true' then raise exception 'Expense assignment idempotent replay failed'; end if;

  listed:=public.list_business_project_budgets('20000000-0000-0000-0000-000000000001');
  if not exists (
    select 1 from jsonb_array_elements(listed) b,
      jsonb_array_elements(b->'lines') l
    where b->>'id'=v_budget_id::text and l->>'id'=line_id::text
      and (l->>'spent')::numeric=30000
      and (l->>'available')::numeric=70000
  ) then raise exception 'Derived budget spent/available totals incorrect'; end if;

  second_budget:=public.upsert_business_project_budget(
    '20000000-0000-0000-0000-000000000001',
    '30000000-0000-0000-0000-000000000002',
    null,'Projet activité secondaire','Client','XOF','active',
    '[{"label":"Transport","allocated_amount":50000}]'::jsonb,
    '40000000-0000-0000-0000-000000000004'
  );
  second_budget_id:=(second_budget->>'id')::uuid;
  select id into second_line_id from public.business_project_budget_lines
    where budget_id=second_budget_id;
  begin
    perform public.set_business_expense_project_budget(
      expense_id,second_budget_id,second_line_id,'60000000-0000-0000-0000-000000000002'
    );
    raise exception 'Cross-activity expense assignment unexpectedly succeeded';
  exception when sqlstate '23514' then null;
  end;

  select id into transport_line_id from public.business_project_budget_lines
    where budget_id=v_budget_id and label='Transport';
  perform public.upsert_business_project_budget(
    '20000000-0000-0000-0000-000000000001',
    '30000000-0000-0000-0000-000000000001',
    v_budget_id,'Projet Alpha','Client test','XOF','active',
    jsonb_build_array(
      jsonb_build_object('id',line_id,'label','Matières premières','allocated_amount',20000,'sort_order',0),
      jsonb_build_object('id',transport_line_id,'label','Transport','allocated_amount',25000,'sort_order',1)
    ),
    '40000000-0000-0000-0000-000000000005'
  );
  listed:=public.list_business_project_budgets('20000000-0000-0000-0000-000000000001');
  if not exists (
    select 1 from jsonb_array_elements(listed) b,
      jsonb_array_elements(b->'lines') l
    where b->>'id'=v_budget_id::text and l->>'id'=line_id::text
      and (l->>'spent')::numeric=30000
      and (l->>'available')::numeric=-10000
  ) then raise exception 'Negative available budget amount must be preserved'; end if;

  update public.business_expenses set status='cancelled' where id=expense_id;
  listed:=public.list_business_project_budgets('20000000-0000-0000-0000-000000000001');
  if not exists (
    select 1 from jsonb_array_elements(listed) b,
      jsonb_array_elements(b->'lines') l
    where b->>'id'=v_budget_id::text and l->>'id'=line_id::text
      and (l->>'spent')::numeric=0
  ) then raise exception 'Cancelled expense must not count as spent'; end if;

  begin
    perform public.upsert_business_project_budget(
      '20000000-0000-0000-0000-000000000002',
      '30000000-0000-0000-0000-000000000003',
      v_budget_id,'Cross-workspace','Client','XOF','active',
      '[{"label":"Illegal","allocated_amount":1}]'::jsonb,
      '40000000-0000-0000-0000-000000000002'
    );
    raise exception 'Cross-workspace budget update unexpectedly succeeded';
  exception when sqlstate 'P0002' then null;
  end;

  begin
    perform public.upsert_business_project_budget(
      '20000000-0000-0000-0000-000000000001',
      '30000000-0000-0000-0000-000000000002',
      v_budget_id,'Cross-activity','Client','XOF','active',
      '[{"label":"Illegal","allocated_amount":1}]'::jsonb,
      '40000000-0000-0000-0000-000000000003'
    );
    raise exception 'Cross-activity budget update unexpectedly succeeded';
  exception when sqlstate 'P0002' then null;
  end;

  begin
    perform public.upsert_business_project_budget(
      '20000000-0000-0000-0000-000000000001',
      '30000000-0000-0000-0000-000000000001',
      v_budget_id,'Conflict','Client','XOF','active',
      '[{"label":"Different payload","allocated_amount":1}]'::jsonb,
      '40000000-0000-0000-0000-000000000001'
    );
    raise exception 'Idempotency key conflict unexpectedly succeeded';
  exception when sqlstate '23505' then null;
  end;

  if has_table_privilege('anon','public.business_project_budgets','SELECT')
    or has_table_privilege('authenticated','public.business_project_budgets','INSERT')
    or has_table_privilege('authenticated','public.business_project_budget_lines','UPDATE')
    or has_table_privilege('authenticated','public.business_project_budgets','SELECT')
    or has_table_privilege('authenticated','public.business_project_budget_requests','SELECT')
    or has_table_privilege('authenticated','public.business_project_expense_assignment_requests','SELECT')
    or has_table_privilege('anon','public.business_project_budget_requests','SELECT') then
    raise exception 'Project budget tables must not be directly accessible through Data API';
  end if;
  if not (
    select bool_and(c.relrowsecurity) from pg_class c
    join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relname in (
      'business_project_budgets','business_project_budget_lines',
      'business_project_budget_requests','business_project_expense_assignment_requests'
    )
  ) then raise exception 'Every project budget table must have RLS enabled'; end if;

  perform set_config('request.jwt.claim.sub','',true);
  begin
    perform public.list_business_project_budgets('20000000-0000-0000-0000-000000000001');
    raise exception 'Unauthenticated project budget read unexpectedly succeeded';
  exception when sqlstate '42501' then null;
  end;
  perform set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000001',true);
  if position('budgets.read' in pg_get_functiondef('public.list_business_project_budgets(uuid)'::regprocedure))=0
    or position('budgets.manage' in pg_get_functiondef('public.upsert_business_project_budget(uuid,uuid,uuid,text,text,text,text,jsonb,uuid)'::regprocedure))=0
    or position('budgets.manage' in pg_get_functiondef('public.set_business_expense_project_budget(uuid,uuid,uuid,uuid)'::regprocedure))=0 then
    raise exception 'Project budget RPCs must use dedicated budgets.read/budgets.manage permissions';
  end if;
  if has_function_privilege('anon','public.list_business_project_budgets(uuid)','EXECUTE')
    or has_function_privilege('anon','public.upsert_business_project_budget(uuid,uuid,uuid,text,text,text,text,jsonb,uuid)','EXECUTE')
    or has_function_privilege('anon','public.set_business_expense_project_budget(uuid,uuid,uuid,uuid)','EXECUTE') then
    raise exception 'Anonymous project budget RPC execution must be denied';
  end if;
  if not has_function_privilege('authenticated','public.list_business_project_budgets(uuid)','EXECUTE')
    or not has_function_privilege('authenticated','public.upsert_business_project_budget(uuid,uuid,uuid,text,text,text,text,jsonb,uuid)','EXECUTE')
    or not has_function_privilege('authenticated','public.set_business_expense_project_budget(uuid,uuid,uuid,uuid)','EXECUTE') then
    raise exception 'Authenticated project budget RPC execution must be granted';
  end if;
  execute $activity_scope_read$
    create or replace function app_private.has_permission(
      target_permission text, target_workspace_id uuid, target_activity_id uuid default null
    ) returns boolean language sql stable security definer set search_path to ''
    as $fn$
      select (select auth.uid())='10000000-0000-0000-0000-000000000002'::uuid
        and target_permission='budgets.read'
        and target_workspace_id='20000000-0000-0000-0000-000000000001'::uuid
        and target_activity_id='30000000-0000-0000-0000-000000000001'::uuid
    $fn$
  $activity_scope_read$;
  perform set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000002',true);
  listed:=public.list_business_project_budgets('20000000-0000-0000-0000-000000000001');
  if not exists(select 1 from jsonb_array_elements(listed) b where b->>'id'=v_budget_id::text)
    or exists(select 1 from jsonb_array_elements(listed) b where b->>'id'=second_budget_id::text) then
    raise exception 'Activity-scoped budget reader must see only permitted activity budgets';
  end if;
  perform set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000001',true);

  execute $permission_stub$
    create or replace function app_private.has_permission(
      target_permission text, target_workspace_id uuid, target_activity_id uuid default null
    ) returns boolean language sql stable security definer set search_path to ''
    as $fn$ select (select auth.uid()) is not null and target_permission='budgets.read' $fn$
  $permission_stub$;
  begin
    perform public.upsert_business_project_budget(
      '20000000-0000-0000-0000-000000000001',
      '30000000-0000-0000-0000-000000000001',
      v_budget_id,'Denied budget update','Client','XOF','active',
      '[{"label":"Denied","allocated_amount":1}]'::jsonb,
      '40000000-0000-0000-0000-000000000009'
    );
    raise exception 'Budget update without budgets.manage unexpectedly succeeded';
  exception when sqlstate '42501' then null;
  end;
  begin
    perform public.set_business_expense_project_budget(
      expense_id,null,null,'60000000-0000-0000-0000-000000000009'
    );
    raise exception 'Expense assignment without budgets.manage unexpectedly succeeded';
  exception when sqlstate '42501' then null;
  end;
  execute $manage_only$
    create or replace function app_private.has_permission(
      target_permission text, target_workspace_id uuid, target_activity_id uuid default null
    ) returns boolean language sql stable security definer set search_path to ''
    as $fn$ select (select auth.uid()) is not null and target_permission='budgets.manage' $fn$
  $manage_only$;
  begin
    perform public.upsert_business_project_budget(
      '20000000-0000-0000-0000-000000000001',
      '30000000-0000-0000-0000-000000000001',
      v_budget_id,'Manage without read','Client','XOF','active',
      '[{"label":"Denied","allocated_amount":1}]'::jsonb,
      '40000000-0000-0000-0000-000000000010'
    );
    raise exception 'Budget mutation without budgets.read unexpectedly succeeded';
  exception when sqlstate '42501' then null;
  end;
  begin
    perform public.set_business_expense_project_budget(
      expense_id,null,null,'60000000-0000-0000-0000-000000000010'
    );
    raise exception 'Expense assignment without budgets.read unexpectedly succeeded';
  exception when sqlstate '42501' then null;
  end;

  execute $read_denied$
    create or replace function app_private.has_permission(
      target_permission text, target_workspace_id uuid, target_activity_id uuid default null
    ) returns boolean language sql stable security definer set search_path to ''
    as $fn$ select false $fn$
  $read_denied$;
  begin
    perform public.list_business_project_budgets('20000000-0000-0000-0000-000000000001');
    raise exception 'Budget read without budgets.read unexpectedly succeeded';
  exception when sqlstate '42501' then null;
  end;
end;
$project_budget_test$;
select 'business project budgets SQL integration tests passed' as result;
