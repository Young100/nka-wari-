do $recurring_expense_test$
declare
  actor uuid := '20000000-0000-0000-0000-000000000001';
  workspace uuid := '30000000-0000-0000-0000-000000000001';
  activity uuid := '40000000-0000-0000-0000-000000000001';
  other_workspace uuid := '30000000-0000-0000-0000-000000000002';
  other_activity uuid := '40000000-0000-0000-0000-000000000002';
  second_activity uuid := '40000000-0000-0000-0000-000000000003';
  v_due_date date := (date_trunc('month',current_date)::date - 1);
  v_template_id uuid;
  template_replay uuid;
  expense_id uuid;
  replay_expense_id uuid;
  record_result jsonb;
  template_result jsonb;
begin
  insert into auth.users(id) values(actor) on conflict do nothing;
  insert into public.workspaces(id,type,status) values
    (workspace,'business','active'),(other_workspace,'business','active')
  on conflict do nothing;
  insert into public.business_activities(id,workspace_id,status) values
    (activity,workspace,'active'),(other_activity,other_workspace,'active'),(second_activity,workspace,'active')
  on conflict do nothing;
  perform set_config('request.jwt.claim.sub',actor::text,true);

  template_result := public.upsert_business_recurring_expense(
    workspace,activity,null,'Loyer bureau','SCI Test','Loyers & charges',
    125000,'XOF','Mensuel',v_due_date,'active',
    '50000000-0000-0000-0000-000000000001'
  );
  v_template_id := (template_result->>'id')::uuid;
  template_replay := (public.upsert_business_recurring_expense(
    workspace,activity,null,'Loyer bureau','SCI Test','Loyers & charges',
    125000,'XOF','Mensuel',v_due_date,'active',
    '50000000-0000-0000-0000-000000000001'
  )->>'id')::uuid;
  if v_template_id is null or v_template_id<>template_replay then
    raise exception 'Recurring template upsert is not idempotent';
  end if;

  if jsonb_array_length(public.list_business_recurring_expenses(workspace))<>1 then
    raise exception 'Recurring template list must return the current workspace template';
  end if;
  if jsonb_array_length(public.list_business_recurring_expenses(other_workspace))<>0 then
    raise exception 'Recurring template list leaked across workspaces';
  end if;

  record_result := public.record_business_recurring_expense(
    v_template_id,v_due_date,'60000000-0000-0000-0000-000000000001'
  );
  expense_id := (record_result->>'expense_id')::uuid;
  replay_expense_id := (public.record_business_recurring_expense(
    v_template_id,v_due_date,'60000000-0000-0000-0000-000000000001'
  )->>'expense_id')::uuid;
  if expense_id is null or expense_id<>replay_expense_id then
    raise exception 'Recurring expense occurrence replay created a different expense';
  end if;
  if (select count(*) from public.business_recurring_expense_occurrences o where o.template_id=v_template_id)<>1 then
    raise exception 'Recurring occurrence was duplicated';
  end if;
  begin
    perform public.record_business_recurring_expense(
      v_template_id,v_due_date,'60000000-0000-0000-0000-000000000009'
    );
    raise exception 'A stale expected due date unexpectedly created the next occurrence';
  exception when sqlstate '22023' then null;
  end;
  if not exists(select 1 from public.business_expenses e
    where e.id=expense_id and e.workspace_id=workspace and e.activity_id=activity
      and e.status='payable' and e.requested_status='payable'
      and e.amount=125000 and e.currency='XOF' and e.due_date=v_due_date) then
    raise exception 'A recurring occurrence must create one payable expense with the template values';
  end if;
  if exists(select 1 from public.transactions) or exists(select 1 from public.transaction_entries) then
    raise exception 'Recording a recurring occurrence must not debit an account or post a ledger transaction';
  end if;
  if (select next_due_date from public.business_recurring_expenses where id=v_template_id)
      <> (date_trunc('month',current_date)::date + interval '1 month - 1 day')::date then
    raise exception 'Monthly month-end recurrence did not preserve the month-end schedule';
  end if;

  execute $allow_permission_stub$
    create or replace function app_private.has_permission(target_permission text,target_workspace_id uuid,target_activity_id uuid default null)
    returns boolean language sql stable security definer set search_path to ''
    as $fn$ select (select auth.uid()) is not null $fn$
  $allow_permission_stub$;

  begin
    perform public.upsert_business_recurring_expense(
      other_workspace,other_activity,v_template_id,'Loyer bureau','SCI Test','Loyers & charges',
      125000,'XOF','Mensuel',
      (select next_due_date from public.business_recurring_expenses where id=v_template_id),
      'active','50000000-0000-0000-0000-000000000004'
    );
    raise exception 'A recurring template with history unexpectedly moved across workspaces';
  exception when sqlstate 'P0002' then null;
  end;
  begin
    perform public.upsert_business_recurring_expense(
      workspace,second_activity,v_template_id,'Loyer bureau','SCI Test','Loyers & charges',
      125000,'XOF','Mensuel',
      (select next_due_date from public.business_recurring_expenses where id=v_template_id),
      'active','50000000-0000-0000-0000-000000000005'
    );
    raise exception 'A recurring template with history unexpectedly moved across activities';
  exception when sqlstate '23514' then null;
  end;

  -- A non-month-end day anchor must survive February clamping and pause/resume edits.
  template_result := public.upsert_business_recurring_expense(
    workspace,activity,null,'Licence logicielle','Editeur Test','Logiciels',
    1000,'XOF','Mensuel','2024-01-30'::date,'active',
    '50000000-0000-0000-0000-000000000006'
  );
  v_template_id := (template_result->>'id')::uuid;
  perform public.record_business_recurring_expense(
    v_template_id,'2024-01-30'::date,'60000000-0000-0000-0000-000000000006'
  );
  if (select next_due_date from public.business_recurring_expenses where id=v_template_id)<>'2024-02-29'::date
    or (select schedule_day from public.business_recurring_expenses where id=v_template_id)<>30
    or (select is_month_end from public.business_recurring_expenses where id=v_template_id) then
    raise exception 'Monthly day-30 anchor was not preserved after February clamping';
  end if;
  perform public.upsert_business_recurring_expense(
    workspace,activity,v_template_id,'Licence logicielle','Editeur Test','Logiciels',
    1000,'XOF','Mensuel','2024-02-29'::date,'paused',
    '50000000-0000-0000-0000-000000000007'
  );
  perform public.upsert_business_recurring_expense(
    workspace,activity,v_template_id,'Licence logicielle','Editeur Test','Logiciels',
    1000,'XOF','Mensuel','2024-02-29'::date,'active',
    '50000000-0000-0000-0000-000000000008'
  );
  if (select schedule_day from public.business_recurring_expenses where id=v_template_id)<>30
    or (select is_month_end from public.business_recurring_expenses where id=v_template_id) then
    raise exception 'Pause/resume changed the original recurrence calendar anchor';
  end if;
  perform public.record_business_recurring_expense(
    v_template_id,'2024-02-29'::date,'60000000-0000-0000-0000-000000000007'
  );
  if (select next_due_date from public.business_recurring_expenses where id=v_template_id)<>'2024-03-30'::date then
    raise exception 'Monthly day-30 recurrence drifted after pause/resume';
  end if;

  -- A paused model remains visible but cannot create an expense.
  perform public.upsert_business_recurring_expense(
    workspace,activity,v_template_id,'Loyer bureau','SCI Test','Loyers & charges',
    125000,'XOF','Mensuel',
    (select next_due_date from public.business_recurring_expenses where id=v_template_id),
    'paused','50000000-0000-0000-0000-000000000002'
  );
  begin
    perform public.record_business_recurring_expense(
      v_template_id,(select next_due_date from public.business_recurring_expenses where id=v_template_id),'60000000-0000-0000-0000-000000000002'
    );
    raise exception 'A paused recurring template unexpectedly created an expense';
  exception when sqlstate '22023' then null;
  end;

  if app_private.advance_business_recurring_due_date('2026-12-31'::date,'Trimestriel'::text,31::smallint,12::smallint,true)<>'2027-03-31'::date then
    raise exception 'Quarterly month-end date calculation is incorrect';
  end if;
  if app_private.advance_business_recurring_due_date('2024-02-29'::date,'Annuel'::text,29::smallint,2::smallint,false)<>'2025-02-28'::date then
    raise exception 'Annual leap-day schedule must clamp to February month-end';
  end if;
  if app_private.advance_business_recurring_due_date('2025-02-28'::date,'Annuel'::text,29::smallint,2::smallint,false)<>'2026-02-28'::date then
    raise exception 'Annual leap-day schedule must retain its original anchor day';
  end if;

  -- The write permission is checked independently from read permission.
  execute $permission_stub$
    create or replace function app_private.has_permission(target_permission text,target_workspace_id uuid,target_activity_id uuid default null)
    returns boolean language sql stable security definer set search_path to ''
    as $fn$ select (select auth.uid()) is not null and target_permission='transactions.read' $fn$
  $permission_stub$;
  begin
    perform public.upsert_business_recurring_expense(
      workspace,activity,null,'Denied','Denied Supplier','Other',
      100,'XOF','Mensuel',current_date,'active',
      '50000000-0000-0000-0000-000000000003'
    );
    raise exception 'Recurring template write without transactions.create unexpectedly succeeded';
  exception when sqlstate '42501' then null;
  end;
  begin
    perform public.record_business_recurring_expense(
      v_template_id,(select next_due_date from public.business_recurring_expenses where id=v_template_id),'60000000-0000-0000-0000-000000000003'
    );
    raise exception 'Recurring occurrence without transactions.create unexpectedly succeeded';
  exception when sqlstate '42501' then null;
  end;
end;
$recurring_expense_test$;

do $recurring_expense_privileges$
begin
  if not (select relrowsecurity from pg_class where oid='public.business_recurring_expenses'::regclass)
    or not (select relrowsecurity from pg_class where oid='public.business_recurring_expense_requests'::regclass)
    or not (select relrowsecurity from pg_class where oid='public.business_recurring_expense_occurrences'::regclass) then
    raise exception 'RLS must be enabled on every recurring expense table';
  end if;
  if has_table_privilege('anon','public.business_recurring_expenses','SELECT')
    or has_table_privilege('authenticated','public.business_recurring_expenses','SELECT')
    or has_table_privilege('authenticated','public.business_recurring_expense_requests','SELECT')
    or has_table_privilege('authenticated','public.business_recurring_expense_occurrences','SELECT') then
    raise exception 'Recurring expense tables must not be directly exposed through the Data API';
  end if;
  if has_function_privilege('anon','public.list_business_recurring_expenses(uuid)','EXECUTE')
    or has_function_privilege('anon','public.upsert_business_recurring_expense(uuid,uuid,uuid,text,text,text,numeric,text,text,date,text,uuid)','EXECUTE')
    or has_function_privilege('anon','public.record_business_recurring_expense(uuid,date,uuid)','EXECUTE') then
    raise exception 'Anonymous recurring expense RPC execution must be denied';
  end if;
  if not has_function_privilege('authenticated','public.list_business_recurring_expenses(uuid)','EXECUTE')
    or not has_function_privilege('authenticated','public.upsert_business_recurring_expense(uuid,uuid,uuid,text,text,text,numeric,text,text,date,text,uuid)','EXECUTE')
    or not has_function_privilege('authenticated','public.record_business_recurring_expense(uuid,date,uuid)','EXECUTE') then
    raise exception 'Authenticated recurring expense RPC execution must be granted';
  end if;
  if has_function_privilege('authenticated','app_private.advance_business_recurring_due_date(date,text,smallint,smallint,boolean)','EXECUTE') then
    raise exception 'Internal recurring schedule helper must not be executable by authenticated users';
  end if;
end;
$recurring_expense_privileges$;

select 'business recurring expenses SQL integration tests passed' as result;
