-- Persistent business recurring-expense templates.
-- Recording an occurrence is an explicit user action and creates a payable only;
-- it never debits an account or posts a ledger transaction automatically.

begin;

create table if not exists public.business_recurring_expenses (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  workspace_type text not null default 'business' check (workspace_type = 'business'),
  activity_id uuid not null,
  label text not null check (char_length(btrim(label)) between 1 and 180),
  supplier_name text not null check (char_length(btrim(supplier_name)) between 1 and 180),
  category text not null check (char_length(btrim(category)) between 1 and 100),
  amount numeric(20,4) not null check (amount > 0),
  currency text not null check (currency in ('XOF','EUR','USD')),
  cadence text not null check (cadence in ('Mensuel','Trimestriel','Annuel')),
  next_due_date date not null,
  schedule_day smallint not null check (schedule_day between 1 and 31),
  schedule_month smallint not null check (schedule_month between 1 and 12),
  is_month_end boolean not null default false,
  status text not null default 'active' check (status in ('active','paused','archived')),
  last_recorded_at timestamptz,
  last_expense_id uuid,
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint business_recurring_expenses_workspace_fk
    foreign key (workspace_id,workspace_type) references public.workspaces(id,type) on delete restrict,
  constraint business_recurring_expenses_activity_fk
    foreign key (activity_id,workspace_id) references public.business_activities(id,workspace_id) on delete restrict,
  constraint business_recurring_expenses_id_workspace_uq unique (id,workspace_id),
  constraint business_recurring_expenses_id_scope_uq unique (id,workspace_id,activity_id)
);

create index if not exists business_recurring_expenses_workspace_due_idx
  on public.business_recurring_expenses(workspace_id,status,next_due_date);

create unique index if not exists business_expenses_id_workspace_uq
  on public.business_expenses(id,workspace_id);

create table if not exists public.business_recurring_expense_requests (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  template_id uuid not null,
  idempotency_key uuid not null,
  request_fingerprint text not null,
  created_at timestamptz not null default now(),
  constraint business_recurring_expense_requests_key_uq unique(workspace_id,idempotency_key),
  constraint business_recurring_expense_requests_template_fk
    foreign key(template_id,workspace_id)
    references public.business_recurring_expenses(id,workspace_id) on delete restrict
);

create table if not exists public.business_recurring_expense_occurrences (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  activity_id uuid not null,
  template_id uuid not null,
  due_date date not null,
  expense_id uuid not null,
  idempotency_key uuid not null,
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  constraint business_recurring_expense_occurrences_period_uq unique(template_id,due_date),
  constraint business_recurring_expense_occurrences_key_uq unique(workspace_id,idempotency_key),
  constraint business_recurring_expense_occurrences_expense_uq unique(expense_id),
  constraint business_recurring_expense_occurrences_template_fk
    foreign key(template_id,workspace_id,activity_id)
    references public.business_recurring_expenses(id,workspace_id,activity_id) on delete restrict,
  constraint business_recurring_expense_occurrences_expense_fk
    foreign key(expense_id,workspace_id)
    references public.business_expenses(id,workspace_id) on delete restrict,
  constraint business_recurring_expense_occurrences_workspace_fk
    foreign key(workspace_id) references public.workspaces(id) on delete restrict
);

create index if not exists business_recurring_expense_occurrences_template_idx
  on public.business_recurring_expense_occurrences(template_id,due_date desc);

alter table public.business_recurring_expenses enable row level security;
alter table public.business_recurring_expense_requests enable row level security;
alter table public.business_recurring_expense_occurrences enable row level security;
revoke all on public.business_recurring_expenses from public,anon,authenticated;
revoke all on public.business_recurring_expense_requests from public,anon,authenticated;
revoke all on public.business_recurring_expense_occurrences from public,anon,authenticated;

create or replace function app_private.advance_business_recurring_due_date(
  target_due_date date,
  target_cadence text,
  target_schedule_day smallint,
  target_schedule_month smallint,
  target_is_month_end boolean
) returns date
language plpgsql immutable
set search_path to ''
as $$
declare
  month_start date;
  month_last_day date;
begin
  month_start := date_trunc('month',target_due_date::timestamp)::date;
  if target_cadence='Mensuel' then
    month_start := (month_start + interval '1 month')::date;
  elsif target_cadence='Trimestriel' then
    month_start := (month_start + interval '3 months')::date;
  elsif target_cadence='Annuel' then
    month_start := make_date(extract(year from target_due_date)::integer + 1,target_schedule_month,1);
  else
    raise exception 'Invalid recurring cadence' using errcode='22023';
  end if;
  month_last_day := (month_start + interval '1 month - 1 day')::date;
  if target_is_month_end then return month_last_day; end if;
  return make_date(
    extract(year from month_start)::integer,
    extract(month from month_start)::integer,
    least(target_schedule_day,extract(day from month_last_day)::integer)
  );
end;
$$;
revoke all on function app_private.advance_business_recurring_due_date(date,text,smallint,smallint,boolean) from public,anon,authenticated;

create or replace function public.list_business_recurring_expenses(target_workspace_id uuid)
returns jsonb
language plpgsql security definer
set search_path to ''
as $$
declare
  actor_id uuid := (select auth.uid());
  result jsonb;
begin
  if actor_id is null then raise exception 'Authentication required' using errcode='42501'; end if;
  if not exists(select 1 from public.workspaces w
    where w.id=target_workspace_id and w.type='business' and w.status='active')
    or not app_private.has_permission('transactions.read',target_workspace_id,null) then
    raise exception 'Business workspace is not accessible' using errcode='42501';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id',r.id,'workspace_id',r.workspace_id,'activity_id',r.activity_id,
    'label',r.label,'supplier_name',r.supplier_name,'category',r.category,
    'amount',r.amount,'currency',r.currency,'cadence',r.cadence,
    'next_due_date',r.next_due_date,'schedule_day',r.schedule_day,
    'schedule_month',r.schedule_month,'is_month_end',r.is_month_end,'status',r.status,
    'last_recorded_at',r.last_recorded_at,'last_expense_id',r.last_expense_id,
    'created_at',r.created_at,'updated_at',r.updated_at
  ) order by r.next_due_date,r.label,r.id),'[]'::jsonb)
  into result
  from public.business_recurring_expenses r
  where r.workspace_id=target_workspace_id and r.status<>'archived'
    and app_private.has_permission('transactions.read',r.workspace_id,r.activity_id);
  return result;
end;
$$;

create or replace function public.upsert_business_recurring_expense(
  target_workspace_id uuid,
  target_activity_id uuid,
  target_template_id uuid,
  target_label text,
  target_supplier_name text,
  target_category text,
  target_amount numeric,
  target_currency text,
  target_cadence text,
  target_next_due_date date,
  target_status text,
  target_idempotency_key uuid
) returns jsonb
language plpgsql security definer
set search_path to ''
as $$
declare
  actor_id uuid := (select auth.uid());
  template_row public.business_recurring_expenses%rowtype;
  prior_request public.business_recurring_expense_requests%rowtype;
  clean_label text := btrim(coalesce(target_label,''));
  clean_supplier text := btrim(coalesce(target_supplier_name,''));
  clean_category text := btrim(coalesce(target_category,''));
  request_fingerprint text;
  v_template_id uuid;
begin
  if actor_id is null then raise exception 'Authentication required' using errcode='42501'; end if;
  if target_idempotency_key is null then raise exception 'Idempotency key required' using errcode='22023'; end if;
  if char_length(clean_label) not between 1 and 180
    or char_length(clean_supplier) not between 1 and 180
    or char_length(clean_category) not between 1 and 100
    or target_amount is null or target_amount<=0 or target_amount>9999999999999999.9999
    or target_currency is null or target_currency not in ('XOF','EUR','USD')
    or (target_currency='XOF' and target_amount<>trunc(target_amount))
    or (target_currency<>'XOF' and target_amount*100<>trunc(target_amount*100))
    or target_cadence is null or target_cadence not in ('Mensuel','Trimestriel','Annuel')
    or target_next_due_date is null
    or target_status is null or target_status not in ('active','paused','archived') then
    raise exception 'Invalid recurring expense fields' using errcode='22023';
  end if;
  if not exists(select 1 from public.workspaces w
    where w.id=target_workspace_id and w.type='business' and w.status='active')
    or not exists(select 1 from public.business_activities a
      where a.id=target_activity_id and a.workspace_id=target_workspace_id and a.status='active')
    or not app_private.has_permission('transactions.create',target_workspace_id,target_activity_id) then
    raise exception 'Business activity write permission required' using errcode='42501';
  end if;

  request_fingerprint := md5(jsonb_build_object(
    'workspace_id',target_workspace_id,'activity_id',target_activity_id,
    'template_id',target_template_id,'label',clean_label,'supplier_name',clean_supplier,
    'category',clean_category,'amount',target_amount,'currency',target_currency,
    'cadence',target_cadence,'next_due_date',target_next_due_date,'status',target_status
  )::text);
  perform pg_advisory_xact_lock(hashtextextended(target_workspace_id::text||':'||target_idempotency_key::text,0));
  select * into prior_request from public.business_recurring_expense_requests
    where workspace_id=target_workspace_id and idempotency_key=target_idempotency_key;
  if found then
    if prior_request.request_fingerprint<>request_fingerprint then
      raise exception 'Idempotency key conflict' using errcode='23505';
    end if;
    return jsonb_build_object('id',prior_request.template_id,'idempotent_replay',true);
  end if;

  if target_template_id is null then
    insert into public.business_recurring_expenses(
      workspace_id,workspace_type,activity_id,label,supplier_name,category,
      amount,currency,cadence,next_due_date,schedule_day,schedule_month,is_month_end,
      status,created_by
    ) values (
      target_workspace_id,'business',target_activity_id,clean_label,clean_supplier,clean_category,
      target_amount,target_currency,target_cadence,target_next_due_date,
      extract(day from target_next_due_date)::smallint,
      extract(month from target_next_due_date)::smallint,
      target_next_due_date=(date_trunc('month',target_next_due_date::timestamp)+interval '1 month - 1 day')::date,
      target_status,actor_id
    ) returning * into template_row;
  else
    select * into template_row from public.business_recurring_expenses
      where id=target_template_id and workspace_id=target_workspace_id
      for update;
    if not found then raise exception 'Recurring expense template not found' using errcode='P0002'; end if;
    if not app_private.has_permission('transactions.create',target_workspace_id,template_row.activity_id) then
      raise exception 'Missing permission for source activity' using errcode='42501';
    end if;
    if template_row.activity_id is distinct from target_activity_id
      and exists(select 1 from public.business_recurring_expense_occurrences o where o.template_id=template_row.id) then
      raise exception 'A recurring template with recorded expenses cannot be moved to another activity' using errcode='23514';
    end if;
    update public.business_recurring_expenses r set
      activity_id=target_activity_id,label=clean_label,supplier_name=clean_supplier,
      category=clean_category,amount=target_amount,currency=target_currency,
      cadence=target_cadence,next_due_date=target_next_due_date,
      schedule_day=case when target_next_due_date is distinct from template_row.next_due_date
        then extract(day from target_next_due_date)::smallint else template_row.schedule_day end,
      schedule_month=case when target_next_due_date is distinct from template_row.next_due_date
        then extract(month from target_next_due_date)::smallint else template_row.schedule_month end,
      is_month_end=case when target_next_due_date is distinct from template_row.next_due_date
        then target_next_due_date=(date_trunc('month',target_next_due_date::timestamp)+interval '1 month - 1 day')::date
        else template_row.is_month_end end,
      status=target_status,updated_at=now()
    where r.id=target_template_id and r.workspace_id=target_workspace_id
    returning * into template_row;
  end if;

  v_template_id:=template_row.id;
  insert into public.business_recurring_expense_requests(
    workspace_id,template_id,idempotency_key,request_fingerprint
  ) values(target_workspace_id,v_template_id,target_idempotency_key,request_fingerprint);
  return jsonb_build_object('id',v_template_id,'idempotent_replay',false);
end;
$$;

create or replace function public.record_business_recurring_expense(
  target_template_id uuid,
  target_expected_due_date date,
  target_idempotency_key uuid
) returns jsonb
language plpgsql security definer
set search_path to ''
as $$
declare
  actor_id uuid := (select auth.uid());
  template_row public.business_recurring_expenses%rowtype;
  prior_occurrence public.business_recurring_expense_occurrences%rowtype;
  v_expense_result jsonb;
  v_created_expense_id uuid;
  v_current_due_date date;
  v_next_due_date date;
begin
  if actor_id is null then raise exception 'Authentication required' using errcode='42501'; end if;
  if target_idempotency_key is null or target_expected_due_date is null then raise exception 'Expected due date and idempotency key are required' using errcode='22023'; end if;

  select * into template_row from public.business_recurring_expenses
    where id=target_template_id;
  if not found then raise exception 'Recurring expense template not found' using errcode='P0002'; end if;
  if not exists(
    select 1 from public.workspaces w
    join public.business_activities a on a.workspace_id=w.id
    where w.id=template_row.workspace_id and w.type='business' and w.status='active'
      and a.id=template_row.activity_id and a.status='active'
  ) then
    raise exception 'Business workspace or activity is inactive' using errcode='42501';
  end if;
  if not app_private.has_permission('transactions.create',template_row.workspace_id,template_row.activity_id) then
    raise exception 'Missing transactions.create permission' using errcode='42501';
  end if;
  select * into template_row from public.business_recurring_expenses
    where id=target_template_id for update;
  if not found then raise exception 'Recurring expense template not found' using errcode='P0002'; end if;
  if not app_private.has_permission('transactions.create',template_row.workspace_id,template_row.activity_id) then
    raise exception 'Missing transactions.create permission' using errcode='42501';
  end if;

  select * into prior_occurrence from public.business_recurring_expense_occurrences
    where workspace_id=template_row.workspace_id and idempotency_key=target_idempotency_key;
  if found then
    if prior_occurrence.template_id<>target_template_id then
      raise exception 'Idempotency key conflict' using errcode='23505';
    end if;
    return jsonb_build_object(
      'template_id',target_template_id,'expense_id',prior_occurrence.expense_id,
      'due_date',prior_occurrence.due_date,'next_due_date',template_row.next_due_date,
      'idempotent_replay',true
    );
  end if;
  if template_row.next_due_date is distinct from target_expected_due_date then
    raise exception 'The scheduled date changed; refresh before recording this occurrence' using errcode='22023';
  end if;
  if template_row.status<>'active' then
    raise exception 'Recurring expense is not active' using errcode='22023';
  end if;
  if template_row.next_due_date>current_date then
    raise exception 'This recurring expense is not due yet' using errcode='22023';
  end if;

  v_current_due_date:=template_row.next_due_date;
  v_next_due_date:=app_private.advance_business_recurring_due_date(
    v_current_due_date,template_row.cadence,template_row.schedule_day,
    template_row.schedule_month,template_row.is_month_end
  );

  v_expense_result:=public.create_business_expense(
    template_row.workspace_id,template_row.activity_id,template_row.label,
    template_row.supplier_name,template_row.category,'MANUAL',template_row.amount,
    template_row.currency,'payable',null,v_current_due_date,target_idempotency_key,null
  );
  v_created_expense_id:=(v_expense_result->>'expense_id')::uuid;

  insert into public.business_recurring_expense_occurrences(
    workspace_id,activity_id,template_id,due_date,expense_id,idempotency_key,created_by
  ) values(
    template_row.workspace_id,template_row.activity_id,template_row.id,v_current_due_date,
    v_created_expense_id,target_idempotency_key,actor_id
  );

  update public.business_recurring_expenses set
    next_due_date=v_next_due_date,last_recorded_at=now(),
    last_expense_id=v_created_expense_id,updated_at=now()
  where id=template_row.id;

  return jsonb_build_object(
    'template_id',template_row.id,'expense_id',v_created_expense_id,
    'due_date',v_current_due_date,'next_due_date',v_next_due_date,
    'idempotent_replay',coalesce((v_expense_result->>'idempotent_replay')::boolean,false)
  );
end;
$$;

revoke all on function public.list_business_recurring_expenses(uuid) from public,anon,authenticated;
revoke all on function public.upsert_business_recurring_expense(uuid,uuid,uuid,text,text,text,numeric,text,text,date,text,uuid) from public,anon,authenticated;
revoke all on function public.record_business_recurring_expense(uuid,date,uuid) from public,anon,authenticated;
grant execute on function public.list_business_recurring_expenses(uuid) to authenticated;
grant execute on function public.upsert_business_recurring_expense(uuid,uuid,uuid,text,text,text,numeric,text,text,date,text,uuid) to authenticated;
grant execute on function public.record_business_recurring_expense(uuid,date,uuid) to authenticated;

commit;
