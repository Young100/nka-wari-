alter table auth.users add column if not exists email text;
alter table auth.users add column if not exists email_confirmed_at timestamptz;
alter table public.business_activities add column if not exists name text not null default 'Test activity';

create table public.workspace_members (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check(role in ('owner','admin','accountant','member')),
  status text not null default 'active' check(status in ('active','suspended')),
  permission_overrides jsonb not null default '{}'::jsonb check(jsonb_typeof(permission_overrides)='object'),
  joined_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key(workspace_id,user_id)
);

create table public.activity_members (
  activity_id uuid not null,
  workspace_id uuid not null,
  user_id uuid not null,
  role text not null default 'member' check(role in ('manager','accountant','member')),
  status text not null default 'active' check(status in ('active','suspended')),
  permission_overrides jsonb not null default '{}'::jsonb check(jsonb_typeof(permission_overrides)='object'),
  added_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key(activity_id,user_id),
  foreign key(activity_id,workspace_id) references public.business_activities(id,workspace_id) on delete cascade,
  foreign key(workspace_id,user_id) references public.workspace_members(workspace_id,user_id) on delete cascade
);

create table public.user_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text,
  avatar_path text,
  locale text not null default 'fr',
  timezone text not null default 'Africa/Ouagadougou',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.permission_audit_logs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  activity_id uuid,
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  target_user_id uuid not null references auth.users(id) on delete restrict,
  action text not null,
  old_overrides jsonb not null,
  new_overrides jsonb not null,
  created_at timestamptz not null default now()
);

alter table public.workspace_members enable row level security;
alter table public.activity_members enable row level security;
alter table public.permission_audit_logs enable row level security;

create or replace function app_private.role_has_permission(target_role text,target_permission text)
returns boolean language sql immutable set search_path to ''
as $$
  select case target_role
    when 'owner' then true
    when 'admin' then target_permission<>'subscriptions.manage'
    when 'accountant' then target_permission=any(array[
      'dashboard.read','accounts.read','transactions.read','transactions.create',
      'transactions.update_draft','invoicing.read','invoicing.create','payments.read',
      'accounting.read','accounting.manage','accounting.export','reports.read','reports.export',
      'tax.read','tax.prepare','tax.export'
    ]::text[])
    when 'manager' then target_permission=any(array[
      'dashboard.read','accounts.read','accounts.create','accounts.update',
      'transactions.read','transactions.create','transactions.update_draft',
      'budgets.read','budgets.manage','savings.read','savings.manage',
      'invoicing.read','invoicing.create','payments.read','reports.read',
      'activity.settings.read','activity.settings.manage'
    ]::text[])
    else false
  end;
$$;
revoke all on function app_private.role_has_permission(text,text) from public,anon,authenticated;

create or replace function app_private.has_permission(
  target_permission text,target_workspace_id uuid,target_activity_id uuid default null
) returns boolean language plpgsql stable security definer set search_path to ''
as $$
declare
  actor_id uuid := (select auth.uid());
  workspace_role text;
  workspace_overrides jsonb;
  activity_role text;
  activity_overrides jsonb;
  default_allowed boolean := false;
  override_value jsonb;
begin
  if actor_id is null or target_workspace_id is null or target_permission is null then return false; end if;
  if target_permission <> all(array[
    'dashboard.read','accounts.read','accounts.create','accounts.update','accounts.archive','accounts.close',
    'transactions.read','transactions.create','transactions.update_draft','transactions.validate','transactions.reverse','transactions.export',
    'transfers.interspace.send','transfers.interspace.accept',
    'budgets.read','budgets.manage','savings.read','savings.manage',
    'invoicing.read','invoicing.create','invoicing.update_draft','invoicing.issue','invoicing.cancel','payments.read',
    'accounting.read','accounting.manage','accounting.export','reports.read','reports.export',
    'collaborators.read','collaborators.invite','collaborators.suspend','collaborators.permissions.manage',
    'activity.settings.read','activity.settings.manage','workspace.settings.read','workspace.settings.manage',
    'subscriptions.manage','tax.read','tax.prepare','tax.export'
  ]::text[]) then return false; end if;

  select wm.role,wm.permission_overrides into workspace_role,workspace_overrides
  from public.workspace_members wm
  join public.workspaces w on w.id=wm.workspace_id
  where wm.workspace_id=target_workspace_id and wm.user_id=actor_id
    and wm.status='active' and w.status='active';
  if not found then return false; end if;
  if target_permission='subscriptions.manage' then return workspace_role='owner'; end if;

  if target_activity_id is null then
    default_allowed:=app_private.role_has_permission(workspace_role,target_permission);
    if workspace_role='owner' then return true; end if;
    if jsonb_typeof(workspace_overrides->target_permission)='boolean' then
      return (workspace_overrides->>target_permission)::boolean;
    end if;
    return default_allowed;
  end if;

  if not exists(
    select 1 from public.business_activities ba
    where ba.id=target_activity_id and ba.workspace_id=target_workspace_id and ba.status='active'
  ) then return false; end if;

  if workspace_role in ('owner','admin') then
    default_allowed:=app_private.role_has_permission(workspace_role,target_permission);
    if workspace_role='owner' then return true; end if;
    if jsonb_typeof(workspace_overrides->target_permission)='boolean' then
      return (workspace_overrides->>target_permission)::boolean;
    end if;
    return default_allowed;
  end if;

  select am.role,am.permission_overrides into activity_role,activity_overrides
  from public.activity_members am
  where am.activity_id=target_activity_id and am.workspace_id=target_workspace_id
    and am.user_id=actor_id and am.status='active';
  if not found then return false; end if;
  if jsonb_typeof(workspace_overrides->target_permission)='boolean'
    and (workspace_overrides->>target_permission)::boolean=false then return false; end if;
  default_allowed:=app_private.role_has_permission(activity_role,target_permission);
  if jsonb_typeof(activity_overrides->target_permission)='boolean' then
    override_value:=activity_overrides->target_permission;
    return (override_value#>>'{}')::boolean;
  end if;
  return default_allowed;
end;
$$;
revoke all on function app_private.has_permission(text,uuid,uuid) from public,anon;
grant execute on function app_private.has_permission(text,uuid,uuid) to authenticated;

create or replace function app_private.is_workspace_member(target_workspace_id uuid)
returns boolean language sql stable security definer set search_path to ''
as $$ select exists(select 1 from public.workspace_members wm where wm.workspace_id=target_workspace_id and wm.user_id=(select auth.uid()) and wm.status='active') $$;
create or replace function app_private.has_activity_access(target_activity_id uuid,target_workspace_id uuid)
returns boolean language sql stable security definer set search_path to ''
as $$ select app_private.has_permission('dashboard.read',target_workspace_id,target_activity_id) $$;

create policy workspace_members_select_member on public.workspace_members
for select to authenticated using(app_private.is_workspace_member(workspace_id));
create policy activity_members_select_authorized on public.activity_members
for select to authenticated using(app_private.has_activity_access(activity_id,workspace_id));

grant all on public.workspace_members,public.activity_members to authenticated,anon;

create or replace function app_private.set_member_permission_overrides(
  target_workspace_id uuid,target_user_id uuid,target_overrides jsonb,target_activity_id uuid default null
) returns void language plpgsql security definer set search_path to ''
as $$
declare
  actor_id uuid := (select auth.uid());
  old_value jsonb;
begin
  if actor_id is null or actor_id=target_user_id then raise exception 'Not allowed' using errcode='42501'; end if;
  if not app_private.has_permission('collaborators.permissions.manage',target_workspace_id,target_activity_id) then
    raise exception 'Permission management required' using errcode='42501';
  end if;
  if target_activity_id is null then
    select permission_overrides into old_value from public.workspace_members
      where workspace_id=target_workspace_id and user_id=target_user_id for update;
    if not found then raise exception 'Target member not found' using errcode='P0002'; end if;
    update public.workspace_members set permission_overrides=target_overrides,updated_at=now()
      where workspace_id=target_workspace_id and user_id=target_user_id;
  else
    select permission_overrides into old_value from public.activity_members
      where workspace_id=target_workspace_id and activity_id=target_activity_id and user_id=target_user_id for update;
    if not found then raise exception 'Target activity member not found' using errcode='P0002'; end if;
    update public.activity_members set permission_overrides=target_overrides,updated_at=now()
      where workspace_id=target_workspace_id and activity_id=target_activity_id and user_id=target_user_id;
  end if;
  insert into public.permission_audit_logs(workspace_id,activity_id,actor_user_id,target_user_id,action,old_overrides,new_overrides)
  values(target_workspace_id,target_activity_id,actor_id,target_user_id,'permission_overrides.updated',
    coalesce(old_value,'{}'::jsonb),target_overrides);
end;
$$;
revoke all on function app_private.set_member_permission_overrides(uuid,uuid,jsonb,uuid) from public,anon,authenticated;
grant execute on function app_private.set_member_permission_overrides(uuid,uuid,jsonb,uuid) to authenticated;

create or replace function public.set_member_permission_overrides(
  target_workspace_id uuid,target_user_id uuid,target_overrides jsonb,target_activity_id uuid default null
) returns void language plpgsql set search_path to ''
as $$
begin
  perform app_private.set_member_permission_overrides(target_workspace_id,target_user_id,target_overrides,target_activity_id);
end;
$$;
revoke all on function public.set_member_permission_overrides(uuid,uuid,jsonb,uuid) from public,anon;
grant execute on function public.set_member_permission_overrides(uuid,uuid,jsonb,uuid) to authenticated;
