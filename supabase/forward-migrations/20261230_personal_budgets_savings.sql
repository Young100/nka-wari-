-- Personal budgets and savings persistence (additive; no production application in this change).
begin;

create table if not exists public.personal_budgets (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text,
  category text not null,
  allocated numeric(18,2) not null check (allocated > 0),
  currency text not null default 'XOF' check (currency in ('XOF','EUR','USD')),
  period text not null,
  period_start date not null,
  period_kind text not null check (period_kind in ('Semaine','Mois','Année')),
  rollover boolean not null default false,
  alert_threshold integer not null default 80 check (alert_threshold in (50,80,100)),
  alert_thresholds text[] not null default array['50','80','100','OVER'],
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint personal_budgets_name_length check (name is null or char_length(btrim(name)) between 1 and 120),
  constraint personal_budgets_category_length check (char_length(btrim(category)) between 1 and 80),
  constraint personal_budgets_period_length check (char_length(btrim(period)) between 1 and 60),
  constraint personal_budgets_xof_integer check (currency <> 'XOF' or allocated = trunc(allocated)),
  constraint personal_budgets_alert_thresholds_check check (alert_thresholds <@ array['50','80','100','OVER']::text[] and cardinality(alert_thresholds) between 1 and 4)
);

create table if not exists public.personal_savings_goals (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 1 and 120),
  mode text not null default 'VIRTUAL_ENVELOPE'
    check (mode in ('VIRTUAL_ENVELOPE','LINKED_ACCOUNT')),
  linked_account_id uuid,
  linked_account_name text,
  target_amount numeric(18,2) not null check (target_amount > 0),
  current_amount numeric(18,2) not null default 0 check (current_amount >= 0),
  currency text not null default 'XOF' check (currency in ('XOF','EUR','USD')),
  target_date date not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint personal_savings_goal_account_fk
    foreign key (linked_account_id)
    references public.financial_accounts(id),
  constraint personal_savings_linked_name_length check (linked_account_name is null or char_length(linked_account_name) <= 120),
  constraint personal_savings_linked_mode_check
    check ((mode = 'LINKED_ACCOUNT' and linked_account_id is not null)
        or (mode = 'VIRTUAL_ENVELOPE' and linked_account_id is null)),
  constraint personal_savings_xof_integer check (currency <> 'XOF' or (target_amount = trunc(target_amount) and current_amount = trunc(current_amount)))
);

create table if not exists public.personal_savings_contributions (
  id uuid primary key default gen_random_uuid(),
  goal_id uuid not null references public.personal_savings_goals(id) on delete cascade,
  request_id uuid not null default gen_random_uuid(),
  amount numeric(18,2) not null check (amount > 0),
  currency text not null check (currency in ('XOF','EUR','USD')),
  contribution_date date not null default current_date,
  note text not null default 'Versement d’épargne'
    check (char_length(note) between 1 and 240),
  created_at timestamptz not null default now(),
  constraint personal_savings_contribution_request_unique unique (goal_id, request_id),
  constraint personal_savings_contribution_xof_integer check (currency <> 'XOF' or amount = trunc(amount))
);


create or replace function public.enforce_personal_savings_linked_account()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $guard$
declare
  account_row public.financial_accounts;
begin
  if new.mode = 'LINKED_ACCOUNT' then
    select * into account_row
    from public.financial_accounts
    where id = new.linked_account_id
      and workspace_id = new.workspace_id
      and workspace_type = 'personal';
    if not found then
      raise exception using errcode = '23503', message = 'LINKED_ACCOUNT_NOT_IN_PERSONAL_WORKSPACE';
    end if;
    if account_row.currency <> new.currency then
      raise exception using errcode = '23514', message = 'LINKED_ACCOUNT_CURRENCY_MISMATCH';
    end if;
  end if;
  return new;
end;
$guard$;

drop trigger if exists personal_savings_linked_account_guard on public.personal_savings_goals;
create trigger personal_savings_linked_account_guard
before insert or update of workspace_id, mode, linked_account_id, currency
on public.personal_savings_goals
for each row execute function public.enforce_personal_savings_linked_account();

create index if not exists personal_budgets_workspace_period_idx
  on public.personal_budgets(workspace_id, period_kind, created_at desc);
create index if not exists personal_savings_goals_workspace_idx
  on public.personal_savings_goals(workspace_id, created_at desc);
create index if not exists personal_savings_contributions_goal_date_idx
  on public.personal_savings_contributions(goal_id, contribution_date desc, created_at desc);

alter table public.personal_budgets enable row level security;
alter table public.personal_savings_goals enable row level security;
alter table public.personal_savings_contributions enable row level security;

drop policy if exists personal_budgets_member_access on public.personal_budgets;
create policy personal_budgets_member_access on public.personal_budgets
  for all to authenticated
  using (
    exists (
      select 1 from public.workspaces w
      join public.workspace_members wm on wm.workspace_id = w.id
      where w.id = personal_budgets.workspace_id
        and w.type = 'personal' and w.status = 'active'
        and wm.user_id = (select auth.uid()) and wm.status = 'active'
    )
  )
  with check (
    exists (
      select 1 from public.workspaces w
      join public.workspace_members wm on wm.workspace_id = w.id
      where w.id = personal_budgets.workspace_id
        and w.type = 'personal' and w.status = 'active'
        and wm.user_id = (select auth.uid()) and wm.status = 'active'
    )
  );

drop policy if exists personal_savings_goals_member_access on public.personal_savings_goals;
create policy personal_savings_goals_member_access on public.personal_savings_goals
  for all to authenticated
  using (
    exists (
      select 1 from public.workspaces w
      join public.workspace_members wm on wm.workspace_id = w.id
      where w.id = personal_savings_goals.workspace_id
        and w.type = 'personal' and w.status = 'active'
        and wm.user_id = (select auth.uid()) and wm.status = 'active'
    )
  )
  with check (
    exists (
      select 1 from public.workspaces w
      join public.workspace_members wm on wm.workspace_id = w.id
      where w.id = personal_savings_goals.workspace_id
        and w.type = 'personal' and w.status = 'active'
        and wm.user_id = (select auth.uid()) and wm.status = 'active'
    )
  );

drop policy if exists personal_savings_contributions_member_access on public.personal_savings_contributions;
create policy personal_savings_contributions_member_access on public.personal_savings_contributions
  for all to authenticated
  using (
    exists (
      select 1 from public.personal_savings_goals g
      join public.workspaces w on w.id = g.workspace_id
      join public.workspace_members wm on wm.workspace_id = w.id
      where g.id = personal_savings_contributions.goal_id
        and w.type = 'personal' and w.status = 'active'
        and wm.user_id = (select auth.uid()) and wm.status = 'active'
    )
  )
  with check (
    exists (
      select 1 from public.personal_savings_goals g
      join public.workspaces w on w.id = g.workspace_id
      join public.workspace_members wm on wm.workspace_id = w.id
      where g.id = personal_savings_contributions.goal_id
        and w.type = 'personal' and w.status = 'active'
        and wm.user_id = (select auth.uid()) and wm.status = 'active'
    )
  );

revoke all on table public.personal_budgets from public, anon, authenticated, service_role;
revoke all on table public.personal_savings_goals from public, anon, authenticated, service_role;
revoke all on table public.personal_savings_contributions from public, anon, authenticated, service_role;

grant select, insert on public.personal_budgets to authenticated;
grant select, insert on public.personal_savings_goals to authenticated;
grant update (mode, linked_account_id, linked_account_name, current_amount, updated_at)
  on public.personal_savings_goals to authenticated;
grant select, insert on public.personal_savings_contributions to authenticated;

create or replace function public.apply_personal_savings_contribution()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $apply$
declare
  goal_row public.personal_savings_goals;
begin
  select * into goal_row from public.personal_savings_goals
  where id = new.goal_id for update;
  if not found or goal_row.mode <> 'VIRTUAL_ENVELOPE' then
    raise exception using errcode = '55000', message = 'LINKED_ACCOUNT_GOAL_IS_READ_ONLY';
  end if;
  if goal_row.currency <> new.currency then
    raise exception using errcode = '23514', message = 'CONTRIBUTION_CURRENCY_MISMATCH';
  end if;
  if goal_row.currency = 'XOF' and new.amount <> trunc(new.amount) then
    raise exception using errcode = '22023', message = 'XOF_AMOUNT_MUST_BE_INTEGER';
  end if;
  update public.personal_savings_goals
  set current_amount = current_amount + new.amount, updated_at = now()
  where id = new.goal_id;
  return new;
end;
$apply$;
drop trigger if exists personal_savings_contribution_apply on public.personal_savings_contributions;
create trigger personal_savings_contribution_apply
after insert on public.personal_savings_contributions
for each row execute function public.apply_personal_savings_contribution();

create or replace function public.add_personal_savings_contribution(
  target_goal_id uuid,
  target_amount numeric,
  target_note text default 'Versement d’épargne',
  target_request_id uuid default gen_random_uuid()
)
returns public.personal_savings_contributions
language plpgsql
security invoker
set search_path = ''
as $contribution$
declare
  goal_row public.personal_savings_goals;
  contribution_row public.personal_savings_contributions;
  clean_note text := coalesce(nullif(btrim(target_note), ''), 'Versement d’épargne');
begin
  if target_amount is null or target_amount <= 0 or target_amount > 9999999999999999.99 then
    raise exception using errcode = '22023', message = 'INVALID_CONTRIBUTION_AMOUNT';
  end if;
  if char_length(clean_note) > 240 then
    raise exception using errcode = '22023', message = 'INVALID_CONTRIBUTION_NOTE';
  end if;

  select * into goal_row
  from public.personal_savings_goals
  where id = target_goal_id
  for update;

  if not found then
    raise exception using errcode = 'P0002', message = 'SAVINGS_GOAL_NOT_FOUND';
  end if;
  if goal_row.mode <> 'VIRTUAL_ENVELOPE' then
    raise exception using errcode = '55000', message = 'LINKED_ACCOUNT_GOAL_IS_READ_ONLY';
  end if;
  select * into contribution_row from public.personal_savings_contributions
  where goal_id = goal_row.id and request_id = target_request_id;
  if found then
    if contribution_row.amount <> target_amount or contribution_row.note <> clean_note then
      raise exception using errcode = '23505', message = 'SAVINGS_CONTRIBUTION_IDEMPOTENCY_CONFLICT';
    end if;
    return contribution_row;
  end if;
  if goal_row.currency = 'XOF' and target_amount <> trunc(target_amount) then
    raise exception using errcode = '22023', message = 'XOF_AMOUNT_MUST_BE_INTEGER';
  end if;

  insert into public.personal_savings_contributions(goal_id, request_id, amount, currency, note)
  values (goal_row.id, target_request_id, target_amount, goal_row.currency, clean_note)
  returning * into contribution_row;

  return contribution_row;
end;
$contribution$;

revoke all on function public.enforce_personal_savings_linked_account() from public, anon, authenticated, service_role;
revoke all on function public.apply_personal_savings_contribution() from public, anon, authenticated, service_role;
revoke all on function public.add_personal_savings_contribution(uuid,numeric,text,uuid) from public, anon, service_role, authenticated;
grant execute on function public.add_personal_savings_contribution(uuid,numeric,text,uuid) to authenticated;

commit;
