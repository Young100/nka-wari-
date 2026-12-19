
create table if not exists public.permission_audit_logs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  activity_id uuid null,
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  target_user_id uuid not null references auth.users(id) on delete restrict,
  action text not null check (action = 'permission_overrides.updated'),
  old_overrides jsonb not null check (jsonb_typeof(old_overrides) = 'object'),
  new_overrides jsonb not null check (jsonb_typeof(new_overrides) = 'object'),
  created_at timestamptz not null default now(),
  constraint permission_audit_logs_activity_fk
    foreign key (activity_id, workspace_id)
    references public.business_activities(id, workspace_id)
    on delete cascade
);

create index if not exists permission_audit_logs_workspace_created_idx
  on public.permission_audit_logs(workspace_id, created_at desc);
create index if not exists permission_audit_logs_activity_created_idx
  on public.permission_audit_logs(activity_id, created_at desc)
  where activity_id is not null;

alter table public.permission_audit_logs enable row level security;

drop policy if exists permission_audit_logs_select_authorized
  on public.permission_audit_logs;
create policy permission_audit_logs_select_authorized
on public.permission_audit_logs
for select
to authenticated
using (
  app_private.has_permission(
    'collaborators.read',
    workspace_id,
    activity_id
  )
);

revoke all on public.permission_audit_logs from anon, authenticated;
grant select on public.permission_audit_logs to authenticated;

create or replace function public.set_member_permission_overrides(
  target_workspace_id uuid,
  target_user_id uuid,
  target_overrides jsonb,
  target_activity_id uuid default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  actor_id uuid := (select auth.uid());
  actor_workspace_role text;
  target_role text;
  old_value jsonb;
  permission_key text;
  permission_value jsonb;
  allowed_keys constant text[] := array[
    'dashboard.read',
    'accounts.read', 'accounts.create', 'accounts.update', 'accounts.archive',
    'transactions.read', 'transactions.create', 'transactions.update_draft',
    'transactions.validate', 'transactions.reverse', 'transactions.export',
    'budgets.read', 'budgets.manage',
    'savings.read', 'savings.manage',
    'invoicing.read', 'invoicing.create', 'invoicing.update_draft',
    'invoicing.issue', 'invoicing.cancel', 'payments.read',
    'accounting.read', 'accounting.manage', 'accounting.export',
    'reports.read', 'reports.export',
    'collaborators.read', 'collaborators.invite', 'collaborators.suspend',
    'collaborators.permissions.manage',
    'activity.settings.read', 'activity.settings.manage',
    'workspace.settings.read', 'workspace.settings.manage',
    'tax.read', 'tax.prepare', 'tax.export'
  ]::text[];
begin
  if actor_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  if target_workspace_id is null or target_user_id is null then
    raise exception 'Workspace and target user are required' using errcode = '22023';
  end if;

  if target_user_id = actor_id then
    raise exception 'You cannot modify your own permission overrides' using errcode = '42501';
  end if;

  if target_overrides is null or jsonb_typeof(target_overrides) <> 'object' then
    raise exception 'Permission overrides must be a JSON object' using errcode = '22023';
  end if;

  select wm.role
    into actor_workspace_role
  from public.workspace_members wm
  join public.workspaces w on w.id = wm.workspace_id
  where wm.workspace_id = target_workspace_id
    and wm.user_id = actor_id
    and wm.status = 'active'
    and w.status = 'active';

  if not found then
    raise exception 'Active workspace membership required' using errcode = '42501';
  end if;

  if not app_private.has_permission(
    'collaborators.permissions.manage',
    target_workspace_id,
    target_activity_id
  ) then
    raise exception 'You are not allowed to manage permissions at this scope' using errcode = '42501';
  end if;

  -- Validate every key and require boolean values.
  for permission_key, permission_value in
    select e.key, e.value from jsonb_each(target_overrides) as e
  loop
    if not (permission_key = any(allowed_keys)) then
      raise exception 'Unknown or protected permission key: %', permission_key
        using errcode = '22023';
    end if;

    if jsonb_typeof(permission_value) <> 'boolean' then
      raise exception 'Permission values must be boolean: %', permission_key
        using errcode = '22023';
    end if;

    -- A manager can only delegate rights that the manager personally holds.
    if (permission_value #>> '{}')::boolean
       and not app_private.has_permission(
         permission_key,
         target_workspace_id,
         target_activity_id
       ) then
      raise exception 'You cannot grant a permission you do not possess: %', permission_key
        using errcode = '42501';
    end if;
  end loop;

  if target_activity_id is null then
    if actor_workspace_role not in ('owner', 'admin') then
      raise exception 'Only workspace owners or admins can manage workspace-level overrides'
        using errcode = '42501';
    end if;

    select wm.role, wm.permission_overrides
      into target_role, old_value
    from public.workspace_members wm
    where wm.workspace_id = target_workspace_id
      and wm.user_id = target_user_id
    for update;

    if not found then
      raise exception 'Target workspace membership not found' using errcode = 'P0002';
    end if;

    if target_role = 'owner' then
      raise exception 'Owner permissions cannot be modified through overrides'
        using errcode = '42501';
    end if;

    update public.workspace_members
      set permission_overrides = target_overrides,
          updated_at = now()
    where workspace_id = target_workspace_id
      and user_id = target_user_id;
  else
    if not exists (
      select 1 from public.business_activities ba
      where ba.id = target_activity_id
        and ba.workspace_id = target_workspace_id
        and ba.status = 'active'
    ) then
      raise exception 'Active activity not found in this workspace' using errcode = 'P0002';
    end if;

    select am.role, am.permission_overrides
      into target_role, old_value
    from public.activity_members am
    where am.activity_id = target_activity_id
      and am.workspace_id = target_workspace_id
      and am.user_id = target_user_id
    for update;

    if not found then
      raise exception 'Target activity membership not found' using errcode = 'P0002';
    end if;

    if actor_workspace_role not in ('owner', 'admin')
       and target_role <> 'member' then
      raise exception 'Activity managers may only customize permissions for members'
        using errcode = '42501';
    end if;

    update public.activity_members
      set permission_overrides = target_overrides,
          updated_at = now()
    where activity_id = target_activity_id
      and workspace_id = target_workspace_id
      and user_id = target_user_id;
  end if;

  insert into public.permission_audit_logs (
    workspace_id,
    activity_id,
    actor_user_id,
    target_user_id,
    action,
    old_overrides,
    new_overrides
  )
  values (
    target_workspace_id,
    target_activity_id,
    actor_id,
    target_user_id,
    'permission_overrides.updated',
    coalesce(old_value, '{}'::jsonb),
    target_overrides
  );
end;
$function$;

revoke all on function public.set_member_permission_overrides(uuid, uuid, jsonb, uuid)
  from public, anon;
grant execute on function public.set_member_permission_overrides(uuid, uuid, jsonb, uuid)
  to authenticated;

comment on table public.permission_audit_logs is
  'Journal immuable des modifications de permissions personnalisées dans les espaces et activités Nka Wari.';
comment on function public.set_member_permission_overrides(uuid, uuid, jsonb, uuid) is
  'Met à jour les permissions personnalisées d’un collaborateur après vérification du périmètre, des droits de l’acteur et des clés autorisées; écrit une trace d’audit.';
