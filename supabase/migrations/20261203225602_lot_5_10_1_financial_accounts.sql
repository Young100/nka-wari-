
-- Lot 5.10.1: financial accounts foundation
-- Financial accounts are permanently scoped to one workspace/activity.
-- Mobile Money account limits are enforced transactionally per holder/operator.

create table public.financial_accounts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  workspace_type text not null,
  activity_id uuid null,
  limit_owner_user_id uuid null,
  name text not null,
  account_type text not null,
  provider_code text null,
  currency text not null default 'XOF',
  account_identifier text null,
  description text null,
  status text not null default 'active',
  closed_at timestamptz null,
  closed_by uuid null,
  closure_reason text null,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint financial_accounts_workspace_fk
    foreign key (workspace_id, workspace_type)
    references public.workspaces (id, type) on delete restrict,

  constraint financial_accounts_activity_fk
    foreign key (activity_id, workspace_id)
    references public.business_activities (id, workspace_id) on delete restrict,

  constraint financial_accounts_holder_fk
    foreign key (limit_owner_user_id)
    references auth.users (id) on delete restrict,

  constraint financial_accounts_closed_by_fk
    foreign key (closed_by)
    references auth.users (id) on delete restrict,

  constraint financial_accounts_created_by_fk
    foreign key (created_by)
    references auth.users (id) on delete restrict,

  constraint financial_accounts_scope_check check (
    (workspace_type = 'personal' and activity_id is null)
    or
    (workspace_type = 'business' and activity_id is not null)
  ),

  constraint financial_accounts_name_check check (
    char_length(btrim(name)) between 1 and 120
  ),

  constraint financial_accounts_type_check check (
    account_type = any (array['cash','mobile_money','bank','savings','other']::text[])
  ),

  constraint financial_accounts_mobile_money_check check (
    (
      account_type = 'mobile_money'
      and provider_code = any (array['orange_money','moov_money','telecel_money','wave']::text[])
      and limit_owner_user_id is not null
    )
    or
    (
      account_type <> 'mobile_money'
      and limit_owner_user_id is null
    )
  ),

  constraint financial_accounts_currency_check check (
    currency ~ '^[A-Z]{3}$'
  ),

  constraint financial_accounts_status_check check (
    status = any (array['active','archived','closed']::text[])
  ),

  constraint financial_accounts_closure_check check (
    (
      status = 'closed'
      and closed_at is not null
      and closed_by is not null
    )
    or
    (
      status <> 'closed'
      and closed_at is null
      and closed_by is null
      and closure_reason is null
    )
  )
);

comment on table public.financial_accounts is
  'Comptes financiers personnels et professionnels de Nka Wari. Le solde est calculé depuis les écritures validées.';
comment on column public.financial_accounts.limit_owner_user_id is
  'Titulaire Auth du compte Mobile Money, utilisé pour appliquer la limite globale par opérateur, tous espaces confondus.';
comment on column public.financial_accounts.account_identifier is
  'Numéro ou référence du compte. Ne doit jamais être exposé sans contrôle d’accès applicatif.';
comment on column public.financial_accounts.status is
  'active: utilisable; archived: non utilisable mais compte dans la limite opérateur; closed: clôture définitive.';

create index financial_accounts_workspace_status_idx
  on public.financial_accounts (workspace_id, status);
create index financial_accounts_activity_status_idx
  on public.financial_accounts (activity_id, status)
  where activity_id is not null;
create index financial_accounts_holder_provider_status_idx
  on public.financial_accounts (limit_owner_user_id, provider_code, status)
  where account_type = 'mobile_money';
create index financial_accounts_created_by_idx
  on public.financial_accounts (created_by);

alter table public.financial_accounts enable row level security;

grant select, insert, update on public.financial_accounts to authenticated;
revoke all on public.financial_accounts from anon;

create policy financial_accounts_select_authorized
on public.financial_accounts
for select
to authenticated
using (
  app_private.has_permission('accounts.read', workspace_id, activity_id)
);

create policy financial_accounts_insert_authorized
on public.financial_accounts
for insert
to authenticated
with check (
  app_private.has_permission('accounts.create', workspace_id, activity_id)
);

create policy financial_accounts_update_authorized
on public.financial_accounts
for update
to authenticated
using (
  app_private.has_permission('accounts.update', workspace_id, activity_id)
  or app_private.has_permission('accounts.archive', workspace_id, activity_id)
  or app_private.has_permission('accounts.close', workspace_id, activity_id)
)
with check (
  app_private.has_permission('accounts.update', workspace_id, activity_id)
  or app_private.has_permission('accounts.archive', workspace_id, activity_id)
  or app_private.has_permission('accounts.close', workspace_id, activity_id)
);

-- Add the close permission to the existing permission allowlists.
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
    'accounts.read', 'accounts.create', 'accounts.update', 'accounts.archive', 'accounts.close',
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

  if target_permission = 'subscriptions.manage' then
    return workspace_role = 'owner';
  end if;

  if target_activity_id is null then
    default_allowed := app_private.role_has_permission(workspace_role, target_permission);
    if workspace_role = 'owner' then return true; end if;
    if jsonb_typeof(workspace_overrides -> target_permission) = 'boolean' then
      return (workspace_overrides ->> target_permission)::boolean;
    end if;
    return default_allowed;
  end if;

  if not exists (
    select 1 from public.business_activities ba
    where ba.id = target_activity_id
      and ba.workspace_id = target_workspace_id
      and ba.status = 'active'
  ) then
    return false;
  end if;

  if workspace_role in ('owner', 'admin') then
    default_allowed := app_private.role_has_permission(workspace_role, target_permission);
    if workspace_role = 'owner' then return true; end if;
    if jsonb_typeof(workspace_overrides -> target_permission) = 'boolean' then
      return (workspace_overrides ->> target_permission)::boolean;
    end if;
    return default_allowed;
  end if;

  select am.role, am.permission_overrides
    into activity_role, activity_overrides
  from public.activity_members am
  where am.activity_id = target_activity_id
    and am.workspace_id = target_workspace_id
    and am.user_id = actor_id
    and am.status = 'active';

  if not found then return false; end if;

  if jsonb_typeof(workspace_overrides -> target_permission) = 'boolean'
     and (workspace_overrides ->> target_permission)::boolean = false then
    return false;
  end if;

  default_allowed := app_private.role_has_permission(activity_role, target_permission);
  if jsonb_typeof(activity_overrides -> target_permission) = 'boolean' then
    override_value := activity_overrides -> target_permission;
    return (override_value #>> '{}')::boolean;
  end if;
  return default_allowed;
end;
$function$;

create or replace function app_private.set_member_permission_overrides(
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
    'accounts.read', 'accounts.create', 'accounts.update', 'accounts.archive', 'accounts.close',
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

  select wm.role into actor_workspace_role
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
    'collaborators.permissions.manage', target_workspace_id, target_activity_id
  ) then
    raise exception 'You are not allowed to manage permissions at this scope' using errcode = '42501';
  end if;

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
    if (permission_value #>> '{}')::boolean
       and not app_private.has_permission(
         permission_key, target_workspace_id, target_activity_id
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
      set permission_overrides = target_overrides, updated_at = now()
    where workspace_id = target_workspace_id and user_id = target_user_id;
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
    if actor_workspace_role not in ('owner', 'admin') and target_role <> 'member' then
      raise exception 'Activity managers may only customize permissions for members'
        using errcode = '42501';
    end if;
    update public.activity_members
      set permission_overrides = target_overrides, updated_at = now()
    where activity_id = target_activity_id
      and workspace_id = target_workspace_id
      and user_id = target_user_id;
  end if;

  insert into public.permission_audit_logs (
    workspace_id, activity_id, actor_user_id, target_user_id,
    action, old_overrides, new_overrides
  )
  values (
    target_workspace_id, target_activity_id, actor_id, target_user_id,
    'permission_overrides.updated', coalesce(old_value, '{}'::jsonb), target_overrides
  );
end;
$function$;

-- Trigger guard: enforce workspace/activity state, holder authorization,
-- terminal closure, immutable account identity and concurrency-safe operator cap.
create or replace function app_private.guard_financial_account()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  actor_id uuid := (select auth.uid());
  old_lock_key bigint;
  new_lock_key bigint;
  current_count bigint;
  has_old_lock boolean := false;
  has_new_lock boolean := false;
begin
  if actor_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  if tg_op = 'INSERT' then
    if new.status <> 'active' then
      raise exception 'New accounts must start active' using errcode = '22023';
    end if;
    if not app_private.has_permission('accounts.create', new.workspace_id, new.activity_id) then
      raise exception 'Missing accounts.create permission' using errcode = '42501';
    end if;
    if new.limit_owner_user_id is not null
       and new.limit_owner_user_id <> actor_id
       and not app_private.is_workspace_manager(new.workspace_id) then
      raise exception 'Only workspace owners or admins can register a Mobile Money account for another user'
        using errcode = '42501';
    end if;
    new.created_by := actor_id;
    new.created_at := now();
  else
    if old.status = 'closed' then
      raise exception 'Closed accounts are immutable' using errcode = '55000';
    end if;

    if new.id is distinct from old.id
       or new.workspace_id is distinct from old.workspace_id
       or new.workspace_type is distinct from old.workspace_type
       or new.activity_id is distinct from old.activity_id
       or new.account_type is distinct from old.account_type
       or new.provider_code is distinct from old.provider_code
       or new.limit_owner_user_id is distinct from old.limit_owner_user_id
       or new.currency is distinct from old.currency
       or new.created_by is distinct from old.created_by
       or new.created_at is distinct from old.created_at then
      raise exception 'Account identity, scope, type, provider, holder and currency are immutable'
        using errcode = '55000';
    end if;

    if new.status is distinct from old.status then
      if new.status = 'archived' then
        if not app_private.has_permission('accounts.archive', old.workspace_id, old.activity_id) then
          raise exception 'Missing accounts.archive permission' using errcode = '42501';
        end if;
      elsif new.status = 'closed' then
        if not app_private.has_permission('accounts.close', old.workspace_id, old.activity_id) then
          raise exception 'Missing accounts.close permission' using errcode = '42501';
        end if;
        new.closed_at := now();
        new.closed_by := actor_id;
      elsif new.status = 'active' and old.status = 'archived' then
        if not app_private.has_permission('accounts.update', old.workspace_id, old.activity_id) then
          raise exception 'Missing accounts.update permission to reactivate an account'
            using errcode = '42501';
        end if;
      else
        raise exception 'Unsupported account status transition' using errcode = '22023';
      end if;
    elsif new.status = 'closed' then
      raise exception 'Closed accounts are immutable' using errcode = '55000';
    elsif not app_private.has_permission('accounts.update', old.workspace_id, old.activity_id) then
      raise exception 'Missing accounts.update permission' using errcode = '42501';
    end if;

    new.updated_at := now();
  end if;

  new.name := btrim(new.name);
  new.currency := upper(btrim(new.currency));

  if not exists (
    select 1 from public.workspaces w
    where w.id = new.workspace_id
      and w.type = new.workspace_type
      and w.status = 'active'
  ) then
    raise exception 'Active workspace with matching type is required' using errcode = '23503';
  end if;

  if new.activity_id is not null and not exists (
    select 1 from public.business_activities ba
    where ba.id = new.activity_id
      and ba.workspace_id = new.workspace_id
      and ba.status = 'active'
  ) then
    raise exception 'Active activity in the selected workspace is required' using errcode = '23503';
  end if;

  if new.account_type = 'mobile_money' then
    if tg_op = 'UPDATE' and old.account_type = 'mobile_money'
       and old.status <> 'closed' then
      old_lock_key := pg_catalog.hashtextextended(
        'nka_wari_mm:' || old.limit_owner_user_id::text || ':' || old.provider_code, 0
      );
      has_old_lock := true;
    end if;

    if new.status <> 'closed' then
      new_lock_key := pg_catalog.hashtextextended(
        'nka_wari_mm:' || new.limit_owner_user_id::text || ':' || new.provider_code, 0
      );
      has_new_lock := true;
    end if;

    if has_old_lock and has_new_lock then
      if old_lock_key = new_lock_key then
        perform pg_catalog.pg_advisory_xact_lock(old_lock_key);
      elsif old_lock_key < new_lock_key then
        perform pg_catalog.pg_advisory_xact_lock(old_lock_key);
        perform pg_catalog.pg_advisory_xact_lock(new_lock_key);
      else
        perform pg_catalog.pg_advisory_xact_lock(new_lock_key);
        perform pg_catalog.pg_advisory_xact_lock(old_lock_key);
      end if;
    elsif has_old_lock then
      perform pg_catalog.pg_advisory_xact_lock(old_lock_key);
    elsif has_new_lock then
      perform pg_catalog.pg_advisory_xact_lock(new_lock_key);
    end if;

    if new.status <> 'closed' then
      select count(*) into current_count
      from public.financial_accounts fa
      where fa.account_type = 'mobile_money'
        and fa.limit_owner_user_id = new.limit_owner_user_id
        and fa.provider_code = new.provider_code
        and fa.status <> 'closed'
        and fa.id is distinct from new.id;

      if current_count >= 2 then
        raise exception 'Mobile Money account limit reached for this holder and operator'
          using errcode = '23514';
      end if;
    end if;
  end if;

  if new.status <> 'closed' then
    new.closed_at := null;
    new.closed_by := null;
    new.closure_reason := null;
  end if;

  return new;
end;
$function$;

revoke all on function app_private.guard_financial_account() from public, anon, authenticated;

create trigger financial_accounts_guard_before_write
before insert or update on public.financial_accounts
for each row execute function app_private.guard_financial_account();

create trigger financial_accounts_set_updated_at
before update on public.financial_accounts
for each row execute function app_private.set_updated_at();
