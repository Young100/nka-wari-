-- Nka Wari — persistent professional project budgets.
-- Forward-only candidate. Must be exercised in isolated PostgreSQL 17 before review.
-- NOT applied to Supabase production.
begin;

create table if not exists public.business_project_budgets (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  workspace_type text not null default 'business' check (workspace_type = 'business'),
  activity_id uuid not null,
  title text not null check (char_length(btrim(title)) between 1 and 180),
  client_name text check (client_name is null or char_length(btrim(client_name)) <= 180),
  currency text not null check (currency in ('XOF','EUR','USD')),
  status text not null default 'active' check (status in ('active','archived')),
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint business_project_budgets_workspace_fk
    foreign key (workspace_id,workspace_type) references public.workspaces(id,type) on delete restrict,
  constraint business_project_budgets_activity_fk
    foreign key (activity_id,workspace_id) references public.business_activities(id,workspace_id) on delete restrict,
  constraint business_project_budgets_scope_uq unique(id,workspace_id,activity_id,currency)
);

create table if not exists public.business_project_budget_lines (
  id uuid primary key default gen_random_uuid(),
  budget_id uuid not null,
  workspace_id uuid not null,
  activity_id uuid not null,
  currency text not null check (currency in ('XOF','EUR','USD')),
  label text not null check (char_length(btrim(label)) between 1 and 160),
  allocated_amount numeric(20,4) not null check (allocated_amount > 0),
  constraint business_project_budget_lines_currency_precision_check
    check ((currency='XOF' and allocated_amount=trunc(allocated_amount))
      or (currency<>'XOF' and allocated_amount=round(allocated_amount,2))),
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint business_project_budget_lines_budget_fk
    foreign key (budget_id,workspace_id,activity_id,currency)
    references public.business_project_budgets(id,workspace_id,activity_id,currency) on delete restrict,
  constraint business_project_budget_lines_scope_uq
    unique(id,budget_id,workspace_id,activity_id,currency)
);

alter table public.business_expenses
  add column if not exists project_budget_id uuid,
  add column if not exists project_budget_line_id uuid;

alter table public.business_expenses
  drop constraint if exists business_expenses_project_budget_pair_check,
  add constraint business_expenses_project_budget_pair_check
    check ((project_budget_id is null and project_budget_line_id is null)
      or (project_budget_id is not null and project_budget_line_id is not null));

do $budget_fk$
begin
  if not exists (select 1 from pg_constraint
    where conname='business_expenses_project_budget_line_fk'
      and conrelid='public.business_expenses'::regclass) then
    alter table public.business_expenses
      add constraint business_expenses_project_budget_line_fk
      foreign key (project_budget_line_id,project_budget_id,workspace_id,activity_id,currency)
      references public.business_project_budget_lines(id,budget_id,workspace_id,activity_id,currency)
      on delete restrict;
  end if;
end;
$budget_fk$;

create table if not exists public.business_project_budget_requests (
  workspace_id uuid not null,
  idempotency_key uuid not null,
  request_fingerprint text not null,
  budget_id uuid not null references public.business_project_budgets(id) on delete restrict,
  created_at timestamptz not null default now(),
  primary key(workspace_id,idempotency_key)
);
revoke all on public.business_project_budget_requests from public,anon,authenticated;

create table if not exists public.business_project_expense_assignment_requests (
  workspace_id uuid not null,
  idempotency_key uuid not null,
  request_fingerprint text not null,
  expense_id uuid not null references public.business_expenses(id) on delete restrict,
  created_at timestamptz not null default now(),
  primary key(workspace_id,idempotency_key)
);
revoke all on public.business_project_expense_assignment_requests from public,anon,authenticated;
alter table public.business_project_budget_requests enable row level security;
alter table public.business_project_expense_assignment_requests enable row level security;

create index if not exists business_project_budgets_workspace_activity_idx
  on public.business_project_budgets(workspace_id,activity_id,status,created_at desc);
create index if not exists business_project_budget_lines_budget_idx
  on public.business_project_budget_lines(budget_id,sort_order,id);
create index if not exists business_expenses_project_budget_idx
  on public.business_expenses(project_budget_id,project_budget_line_id)
  where project_budget_id is not null;

alter table public.business_project_budgets enable row level security;
alter table public.business_project_budget_lines enable row level security;
revoke all on public.business_project_budgets,public.business_project_budget_lines from public,anon,authenticated;
revoke all on public.business_expenses from anon,authenticated;
grant select on public.business_expenses to authenticated;

-- Read model: spent is derived from non-cancelled expenses, never stored.
create or replace function public.list_business_project_budgets(target_workspace_id uuid)
returns jsonb
language plpgsql security definer
set search_path to ''
as $$
declare actor_id uuid := (select auth.uid());
declare result jsonb;
begin
  if actor_id is null then raise exception 'Authentication required' using errcode='42501'; end if;
  if not exists(select 1 from public.workspaces w
    where w.id=target_workspace_id and w.type='business' and w.status='active')
    or not (
      app_private.has_permission('budgets.read',target_workspace_id,null)
      or exists(
        select 1 from public.business_activities a
        where a.workspace_id=target_workspace_id and a.status='active'
          and app_private.has_permission('budgets.read',target_workspace_id,a.id)
      )
    ) then
    raise exception 'Business workspace is not accessible' using errcode='42501';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id',b.id,'workspace_id',b.workspace_id,'activity_id',b.activity_id,
    'title',b.title,'client_name',b.client_name,'currency',b.currency,'status',b.status,
    'created_at',b.created_at,'updated_at',b.updated_at,
    'lines',coalesce((
      select jsonb_agg(jsonb_build_object(
        'id',l.id,'label',l.label,'allocated_amount',l.allocated_amount,
        'spent',coalesce(x.spent,0),'available',l.allocated_amount-coalesce(x.spent,0),
        'sort_order',l.sort_order
      ) order by l.sort_order,l.id)
      from public.business_project_budget_lines l
      left join lateral (
        select sum(e.amount) spent
        from public.business_expenses e
        where e.project_budget_line_id=l.id and e.project_budget_id=b.id
          and e.workspace_id=b.workspace_id and e.activity_id=b.activity_id
          and e.currency=b.currency and e.status<>'cancelled'
      ) x on true
      where l.budget_id=b.id
    ),'[]'::jsonb)
  ) order by b.updated_at desc,b.id), '[]'::jsonb)
  into result
  from public.business_project_budgets b
  where b.workspace_id=target_workspace_id
    and app_private.has_permission('budgets.read',b.workspace_id,b.activity_id);
  return result;
end;
$$;

-- Atomic create/update of a project budget and its lines.
-- Existing line IDs may be retained; omitted lines cannot be removed while expenses reference them.
create or replace function public.upsert_business_project_budget(
  target_workspace_id uuid,
  target_activity_id uuid,
  target_budget_id uuid,
  target_title text,
  target_client_name text,
  target_currency text,
  target_status text,
  target_lines jsonb,
  target_idempotency_key uuid
) returns jsonb
language plpgsql security definer
set search_path to ''
as $$
declare actor_id uuid := (select auth.uid());
declare v_budget_id uuid;
declare line jsonb;
declare line_id uuid;
declare clean_title text := btrim(coalesce(target_title,''));
declare line_count integer := 0;
declare request_fingerprint text;
declare prior_request public.business_project_budget_requests%rowtype;
declare processed_line_ids uuid[] := array[]::uuid[];
begin
  if actor_id is null then raise exception 'Authentication required' using errcode='42501'; end if;
  if target_idempotency_key is null then raise exception 'Idempotency key required' using errcode='22023'; end if;
  if char_length(clean_title) not between 1 and 180
    or char_length(btrim(coalesce(target_client_name,''))) > 180
    or target_currency is null or target_currency not in ('XOF','EUR','USD')
    or target_status is null or target_status not in ('active','archived')
    or target_lines is null or jsonb_typeof(target_lines)<>'array'
    or jsonb_array_length(target_lines) not between 1 and 100 then
    raise exception 'Invalid project budget payload' using errcode='22023';
  end if;
  if not app_private.has_permission('budgets.manage',target_workspace_id,target_activity_id)
    or not app_private.has_permission('budgets.read',target_workspace_id,target_activity_id) then
    raise exception 'Missing budgets.read or budgets.manage permission' using errcode='42501';
  end if;
  request_fingerprint:=md5(jsonb_build_object(
    'budget_id',target_budget_id,
    'title',clean_title,
    'client_name',nullif(btrim(coalesce(target_client_name,'')),''),
    'currency',target_currency,
    'status',target_status,
    'lines',target_lines
  )::text);
  perform pg_advisory_xact_lock(hashtextextended(target_workspace_id::text||':'||target_idempotency_key::text,0));
  select * into prior_request from public.business_project_budget_requests
    where workspace_id=target_workspace_id and idempotency_key=target_idempotency_key;
  if found then
    if prior_request.request_fingerprint<>request_fingerprint then
      raise exception 'Idempotency key conflict' using errcode='23505';
    end if;
    return jsonb_build_object('id',prior_request.budget_id,'saved',true,'idempotent_replay',true);
  end if;
  if not exists(select 1 from public.workspaces w where w.id=target_workspace_id
    and w.type='business' and w.status='active')
    or not exists(select 1 from public.business_activities a where a.id=target_activity_id
      and a.workspace_id=target_workspace_id and a.status='active') then
    raise exception 'Business activity not found' using errcode='P0002';
  end if;

  if target_budget_id is null then
    insert into public.business_project_budgets(
      workspace_id,workspace_type,activity_id,title,client_name,currency,status,created_by
    ) values (
      target_workspace_id,'business',target_activity_id,clean_title,
      nullif(btrim(coalesce(target_client_name,'')),''),target_currency,target_status,actor_id
    ) returning id into v_budget_id;
  else
    select id into v_budget_id from public.business_project_budgets
      where id=target_budget_id and workspace_id=target_workspace_id
        and activity_id=target_activity_id and currency=target_currency
      for update;
    if v_budget_id is null then raise exception 'Project budget not found' using errcode='P0002'; end if;
    update public.business_project_budgets set
      title=clean_title,client_name=nullif(btrim(coalesce(target_client_name,'')),''),
      status=target_status,updated_at=now()
      where id=v_budget_id;
  end if;

  for line in select value from jsonb_array_elements(target_lines)
  loop
    if jsonb_typeof(line)<>'object'
      or char_length(btrim(coalesce(line->>'label',''))) not between 1 and 160
      or coalesce((line->>'allocated_amount')::numeric,0)<=0
      or (target_currency='XOF' and (line->>'allocated_amount')::numeric<>trunc((line->>'allocated_amount')::numeric))
      or (target_currency<>'XOF' and (line->>'allocated_amount')::numeric<>round((line->>'allocated_amount')::numeric,2)) then
      raise exception 'Invalid project budget line' using errcode='22023';
    end if;
    line_id:=nullif(line->>'id','')::uuid;
    if line_id is null then
      insert into public.business_project_budget_lines(
        budget_id,workspace_id,activity_id,currency,label,allocated_amount,sort_order
      ) values (v_budget_id,target_workspace_id,target_activity_id,target_currency,
        btrim(line->>'label'),(line->>'allocated_amount')::numeric,
        coalesce((line->>'sort_order')::integer,line_count))
      returning id into line_id;
    else
      update public.business_project_budget_lines l set
        label=btrim(line->>'label'),allocated_amount=(line->>'allocated_amount')::numeric,
        sort_order=coalesce((line->>'sort_order')::integer,line_count),updated_at=now()
      where l.id=line_id and l.budget_id=v_budget_id
        and l.workspace_id=target_workspace_id and l.activity_id=target_activity_id
        and l.currency=target_currency;
      if not found then raise exception 'Project budget line not found' using errcode='P0002'; end if;
    end if;
    processed_line_ids:=array_append(processed_line_ids,line_id);
    line_count:=line_count+1;
  end loop;

  -- Delete omitted lines only when they have no linked expenses. FK RESTRICT is the final guard.
  delete from public.business_project_budget_lines l
  where l.budget_id=v_budget_id
    and not (l.id = any(processed_line_ids))
    and not exists(select 1 from public.business_expenses e where e.project_budget_line_id=l.id);

  update public.business_project_budgets set updated_at=now() where id=v_budget_id;
  insert into public.business_project_budget_requests(workspace_id,idempotency_key,request_fingerprint,budget_id)
    values(target_workspace_id,target_idempotency_key,request_fingerprint,v_budget_id);
  return jsonb_build_object('id',v_budget_id,'saved',true,'idempotent_replay',false);
end;
$$;

-- Explicitly reassign an existing expense only within its exact workspace/activity/currency scope.
create or replace function public.set_business_expense_project_budget(
  target_expense_id uuid,
  target_budget_id uuid,
  target_line_id uuid,
  target_idempotency_key uuid
) returns jsonb
language plpgsql security definer
set search_path to ''
as $$
declare actor_id uuid := (select auth.uid());
declare expense_row public.business_expenses%rowtype;
declare budget_row public.business_project_budgets%rowtype;
declare line_row public.business_project_budget_lines%rowtype;
declare prior_request public.business_project_expense_assignment_requests%rowtype;
declare request_fingerprint text;
begin
  if actor_id is null then raise exception 'Authentication required' using errcode='42501'; end if;
  if target_idempotency_key is null then raise exception 'Idempotency key required' using errcode='22023'; end if;
  select * into expense_row from public.business_expenses where id=target_expense_id for update;
  if not found then raise exception 'Business expense not found' using errcode='P0002'; end if;
  if not app_private.has_permission('budgets.manage',expense_row.workspace_id,expense_row.activity_id)
    or not app_private.has_permission('budgets.read',expense_row.workspace_id,expense_row.activity_id) then
    raise exception 'Missing budgets.read or budgets.manage permission' using errcode='42501';
  end if;

  request_fingerprint:=md5(concat_ws('|',target_expense_id::text,
    coalesce(target_budget_id::text,''),coalesce(target_line_id::text,'')));
  perform pg_advisory_xact_lock(hashtextextended(expense_row.workspace_id::text||':'||target_idempotency_key::text,0));
  select * into prior_request from public.business_project_expense_assignment_requests
    where workspace_id=expense_row.workspace_id and idempotency_key=target_idempotency_key;
  if found then
    if prior_request.request_fingerprint<>request_fingerprint or prior_request.expense_id<>target_expense_id then
      raise exception 'Idempotency key conflict' using errcode='23505';
    end if;
    return jsonb_build_object('expense_id',target_expense_id,'idempotent_replay',true);
  end if;

  if target_budget_id is null and target_line_id is null then
    update public.business_expenses set project_budget_id=null,project_budget_line_id=null,updated_at=now()
      where id=expense_row.id;
    insert into public.business_project_expense_assignment_requests(workspace_id,idempotency_key,request_fingerprint,expense_id)
      values(expense_row.workspace_id,target_idempotency_key,request_fingerprint,expense_row.id);
    return jsonb_build_object('expense_id',expense_row.id,'detached',true,'idempotent_replay',false);
  end if;
  if target_budget_id is null or target_line_id is null then
    raise exception 'Budget and line must both be provided' using errcode='22023';
  end if;
  if expense_row.status='cancelled' then
    raise exception 'Cancelled expenses cannot be assigned to a project budget' using errcode='23514';
  end if;
  select * into budget_row from public.business_project_budgets
    where id=target_budget_id and workspace_id=expense_row.workspace_id
      and activity_id=expense_row.activity_id and currency=expense_row.currency
      and status='active';
  if not found then raise exception 'Project budget is not compatible' using errcode='23514'; end if;
  select * into line_row from public.business_project_budget_lines
    where id=target_line_id and budget_id=budget_row.id
      and workspace_id=expense_row.workspace_id and activity_id=expense_row.activity_id
      and currency=expense_row.currency;
  if not found then raise exception 'Project budget line is not compatible' using errcode='23514'; end if;
  update public.business_expenses set project_budget_id=budget_row.id,
    project_budget_line_id=line_row.id,updated_at=now() where id=expense_row.id;
  insert into public.business_project_expense_assignment_requests(workspace_id,idempotency_key,request_fingerprint,expense_id)
    values(expense_row.workspace_id,target_idempotency_key,request_fingerprint,expense_row.id);
  return jsonb_build_object('expense_id',expense_row.id,'budget_id',budget_row.id,'line_id',line_row.id,'idempotent_replay',false);
end;
$$;

revoke all on function public.list_business_project_budgets(uuid) from public,anon;
revoke all on function public.upsert_business_project_budget(uuid,uuid,uuid,text,text,text,text,jsonb,uuid) from public,anon;
revoke all on function public.set_business_expense_project_budget(uuid,uuid,uuid,uuid) from public,anon;
grant execute on function public.list_business_project_budgets(uuid) to authenticated;
grant execute on function public.upsert_business_project_budget(uuid,uuid,uuid,text,text,text,text,jsonb,uuid) to authenticated;
grant execute on function public.set_business_expense_project_budget(uuid,uuid,uuid,uuid) to authenticated;

commit;
