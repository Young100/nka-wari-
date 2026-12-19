
create or replace function app_private.role_has_permission(
  target_role text,
  target_permission text
)
returns boolean
language sql
immutable
security invoker
set search_path = ''
as $function$
  select case target_role
    when 'owner' then true
    when 'admin' then target_permission <> 'subscriptions.manage'
    when 'accountant' then target_permission = any (array[
      'dashboard.read',
      'accounts.read',
      'transactions.read',
      'transactions.create',
      'transactions.update_draft',
      'invoicing.read',
      'invoicing.create',
      'accounting.read',
      'accounting.manage',
      'accounting.export',
      'reports.read',
      'reports.export',
      'tax.read',
      'tax.prepare',
      'tax.export'
    ]::text[])
    when 'manager' then target_permission = any (array[
      'dashboard.read',
      'accounts.read',
      'accounts.create',
      'accounts.update',
      'transactions.read',
      'transactions.create',
      'transactions.update_draft',
      'budgets.read',
      'budgets.manage',
      'savings.read',
      'savings.manage',
      'invoicing.read',
      'invoicing.create',
      'payments.read',
      'reports.read',
      'activity.settings.read',
      'activity.settings.manage'
    ]::text[])
    else false
  end;
$function$;

create or replace function app_private.has_permission(
  target_permission text,
  target_workspace_id uuid,
  target_activity_id uuid default null
)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  actor_id uuid := (select auth.uid());
  workspace_role text;
  workspace_overrides jsonb;
  activity_role text;
  activity_overrides jsonb;
  default_allowed boolean := false;
  override_value jsonb;
begin
  if actor_id is null
     or target_workspace_id is null
     or target_permission is null then
    return false;
  end if;

  if target_permission <> all (array[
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
    'subscriptions.manage',
    'tax.read', 'tax.prepare', 'tax.export'
  ]::text[]) then
    return false;
  end if;

  select wm.role, wm.permission_overrides
    into workspace_role, workspace_overrides
  from public.workspace_members wm
  join public.workspaces w on w.id = wm.workspace_id
  where wm.workspace_id = target_workspace_id
    and wm.user_id = actor_id
    and wm.status = 'active'
    and w.status = 'active';

  if not found then
    return false;
  end if;

  -- Les privilèges de propriété et d'abonnement ne sont jamais délégables.
  if target_permission = 'subscriptions.manage' then
    return workspace_role = 'owner';
  end if;

  if target_activity_id is null then
    default_allowed := app_private.role_has_permission(workspace_role, target_permission);

    if workspace_role = 'owner' then
      return true;
    end if;

    if jsonb_typeof(workspace_overrides -> target_permission) = 'boolean' then
      return (workspace_overrides ->> target_permission)::boolean;
    end if;

    return default_allowed;
  end if;

  -- L'activité doit appartenir à l'espace actif et être elle-même active.
  if not exists (
    select 1
    from public.business_activities ba
    where ba.id = target_activity_id
      and ba.workspace_id = target_workspace_id
      and ba.status = 'active'
  ) then
    return false;
  end if;

  -- Owner et Admin ont accès à toutes les activités de leur espace.
  if workspace_role in ('owner', 'admin') then
    default_allowed := app_private.role_has_permission(workspace_role, target_permission);

    if workspace_role = 'owner' then
      return true;
    end if;

    if jsonb_typeof(workspace_overrides -> target_permission) = 'boolean' then
      return (workspace_overrides ->> target_permission)::boolean;
    end if;

    return default_allowed;
  end if;

  -- Les autres rôles doivent avoir une adhésion active à cette activité.
  select am.role, am.permission_overrides
    into activity_role, activity_overrides
  from public.activity_members am
  where am.activity_id = target_activity_id
    and am.workspace_id = target_workspace_id
    and am.user_id = actor_id
    and am.status = 'active';

  if not found then
    return false;
  end if;

  -- Un refus explicite au niveau de l'espace reste prioritaire.
  if jsonb_typeof(workspace_overrides -> target_permission) = 'boolean'
     and (workspace_overrides ->> target_permission)::boolean = false then
    return false;
  end if;

  default_allowed := app_private.role_has_permission(activity_role, target_permission);

  -- Les exceptions de l'activité peuvent accorder ou retirer un droit,
  -- mais ne peuvent pas contourner un refus explicite de l'espace.
  if jsonb_typeof(activity_overrides -> target_permission) = 'boolean' then
    override_value := activity_overrides -> target_permission;
    return (override_value #>> '{}')::boolean;
  end if;

  return default_allowed;
end;
$function$;

comment on function app_private.role_has_permission(text, text)
  is 'Définit les permissions par défaut associées à un rôle Nka Wari.';
comment on function app_private.has_permission(text, uuid, uuid)
  is 'Évalue un droit à partir du rôle, du statut et des exceptions de permissions au niveau espace ou activité.';

revoke all on function app_private.role_has_permission(text, text) from public, anon, authenticated;
revoke all on function app_private.has_permission(text, uuid, uuid) from public, anon;
grant execute on function app_private.has_permission(text, uuid, uuid) to authenticated;
