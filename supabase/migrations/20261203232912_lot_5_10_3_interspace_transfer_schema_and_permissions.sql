
create table public.interspace_transfers (
  id uuid primary key default gen_random_uuid(),
  source_workspace_id uuid not null,
  source_workspace_type text not null,
  source_activity_id uuid,
  source_account_id uuid not null references public.financial_accounts(id) on delete restrict,
  destination_workspace_id uuid not null,
  destination_workspace_type text not null,
  destination_activity_id uuid,
  destination_account_id uuid not null references public.financial_accounts(id) on delete restrict,
  requested_by uuid not null references auth.users(id) on delete restrict,
  accepted_by uuid references auth.users(id) on delete restrict,
  status text not null default 'pending_acceptance'
    check (status in ('pending_acceptance','accepted','rejected','expired')),
  source_amount numeric(20,4) not null check (source_amount > 0),
  source_currency text not null check (source_currency ~ '^[A-Z]{3}$'),
  destination_amount numeric(20,4) not null check (destination_amount > 0),
  destination_currency text not null check (destination_currency ~ '^[A-Z]{3}$'),
  exchange_rate numeric(24,12),
  exchange_rate_source text,
  exchange_rate_provider text,
  exchange_rate_at timestamptz,
  fee_amount numeric(20,4) not null default 0 check (fee_amount >= 0),
  fee_currency text not null check (fee_currency ~ '^[A-Z]{3}$'),
  idempotency_key text check (idempotency_key is null or char_length(idempotency_key) between 8 and 200),
  note text check (note is null or char_length(note) <= 1000),
  reject_reason text check (reject_reason is null or char_length(reject_reason) <= 1000),
  expires_at timestamptz not null default (now() + interval '7 days'),
  responded_at timestamptz,
  source_transaction_id uuid references public.transactions(id) on delete restrict,
  destination_transaction_id uuid references public.transactions(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint interspace_transfers_different_workspaces check (source_workspace_id <> destination_workspace_id),
  constraint interspace_transfers_source_scope check (
    (source_workspace_type='personal' and source_activity_id is null)
    or (source_workspace_type='business' and source_activity_id is not null)),
  constraint interspace_transfers_destination_scope check (
    (destination_workspace_type='personal' and destination_activity_id is null)
    or (destination_workspace_type='business' and destination_activity_id is not null)),
  constraint interspace_transfers_rate_check check (
    (source_currency=destination_currency and exchange_rate is null
      and exchange_rate_source is null and exchange_rate_provider is null and exchange_rate_at is null)
    or (source_currency<>destination_currency and exchange_rate>0
      and exchange_rate_source in ('provider','manual') and exchange_rate_at is not null
      and (exchange_rate_source<>'provider' or exchange_rate_provider is not null))),
  constraint interspace_transfers_fee_matches_source_check check (fee_currency=source_currency),
  constraint interspace_transfers_response_check check (
    (status='pending_acceptance' and accepted_by is null and responded_at is null
      and source_transaction_id is null and destination_transaction_id is null and reject_reason is null)
    or (status='accepted' and accepted_by is not null and responded_at is not null
      and source_transaction_id is not null and destination_transaction_id is not null and reject_reason is null)
    or (status='rejected' and accepted_by is not null and responded_at is not null
      and source_transaction_id is null and destination_transaction_id is null)
    or (status='expired' and accepted_by is null and responded_at is not null
      and source_transaction_id is null and destination_transaction_id is null)),
  constraint interspace_transfers_source_workspace_fk
    foreign key (source_workspace_id,source_workspace_type) references public.workspaces(id,type) on delete restrict,
  constraint interspace_transfers_destination_workspace_fk
    foreign key (destination_workspace_id,destination_workspace_type) references public.workspaces(id,type) on delete restrict,
  constraint interspace_transfers_source_activity_fk
    foreign key (source_activity_id,source_workspace_id) references public.business_activities(id,workspace_id) on delete restrict,
  constraint interspace_transfers_destination_activity_fk
    foreign key (destination_activity_id,destination_workspace_id) references public.business_activities(id,workspace_id) on delete restrict
);

create unique index interspace_transfers_idempotency_uidx
  on public.interspace_transfers(source_workspace_id,idempotency_key) where idempotency_key is not null;
create index interspace_transfers_source_pending_idx
  on public.interspace_transfers(source_account_id,status,expires_at);
create index interspace_transfers_destination_pending_idx
  on public.interspace_transfers(destination_account_id,status,expires_at);
create index interspace_transfers_source_workspace_idx
  on public.interspace_transfers(source_workspace_id,status,created_at desc);
create index interspace_transfers_destination_workspace_idx
  on public.interspace_transfers(destination_workspace_id,status,created_at desc);

alter table public.interspace_transfers enable row level security;
create policy interspace_transfers_read_by_account_scope
on public.interspace_transfers for select to authenticated
using (
  app_private.has_permission('accounts.read',source_workspace_id,source_activity_id)
  or app_private.has_permission('accounts.read',destination_workspace_id,destination_activity_id)
);
revoke all on public.interspace_transfers from anon,authenticated;
grant select on public.interspace_transfers to authenticated;
grant all on public.interspace_transfers to service_role;

alter table public.transactions add column interspace_transfer_id uuid
  references public.interspace_transfers(id) on delete restrict;
alter table public.transactions drop constraint transactions_type_check;
alter table public.transactions add constraint transactions_type_check check (
  transaction_type=any(array[
    'income','expense','transfer','deposit','withdrawal','opening_balance',
    'adjustment','reversal','interspace_transfer_out','interspace_transfer_in'
  ]::text[]));
alter table public.transactions add constraint transactions_interspace_link_check check (
  (transaction_type in ('interspace_transfer_out','interspace_transfer_in') and interspace_transfer_id is not null)
  or (transaction_type not in ('interspace_transfer_out','interspace_transfer_in') and interspace_transfer_id is null));

alter table public.transaction_entries drop constraint transaction_entries_role_check;
alter table public.transaction_entries add constraint transaction_entries_role_check check (
  entry_role=any(array[
    'income','expense','transfer_out','transfer_in','deposit','withdrawal',
    'opening_balance','adjustment','reversal','interspace_transfer_out','interspace_transfer_in'
  ]::text[]));

create or replace function app_private.has_permission(
  target_permission text,target_workspace_id uuid,target_activity_id uuid default null
) returns boolean language plpgsql stable security definer set search_path=''
as $function$
declare
 actor_id uuid := (select auth.uid());
 workspace_role text; workspace_overrides jsonb; activity_role text; activity_overrides jsonb;
 default_allowed boolean := false; override_value jsonb;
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
 from public.workspace_members wm join public.workspaces w on w.id=wm.workspace_id
 where wm.workspace_id=target_workspace_id and wm.user_id=actor_id and wm.status='active' and w.status='active';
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
 if not exists(select 1 from public.business_activities ba where ba.id=target_activity_id
   and ba.workspace_id=target_workspace_id and ba.status='active') then return false; end if;
 if workspace_role in ('owner','admin') then
  default_allowed:=app_private.role_has_permission(workspace_role,target_permission);
  if workspace_role='owner' then return true; end if;
  if jsonb_typeof(workspace_overrides->target_permission)='boolean' then
   return (workspace_overrides->>target_permission)::boolean;
  end if;
  return default_allowed;
 end if;
 select am.role,am.permission_overrides into activity_role,activity_overrides
 from public.activity_members am where am.activity_id=target_activity_id and am.workspace_id=target_workspace_id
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
$function$;

create or replace function app_private.set_member_permission_overrides(
 target_workspace_id uuid,target_user_id uuid,target_overrides jsonb,target_activity_id uuid default null
) returns void language plpgsql security definer set search_path=''
as $function$
declare
 actor_id uuid := (select auth.uid()); actor_workspace_role text; target_role text; old_value jsonb;
 permission_key text; permission_value jsonb;
 allowed_keys constant text[]:=array[
  'dashboard.read','accounts.read','accounts.create','accounts.update','accounts.archive','accounts.close',
  'transactions.read','transactions.create','transactions.update_draft','transactions.validate','transactions.reverse','transactions.export',
  'transfers.interspace.send','transfers.interspace.accept',
  'budgets.read','budgets.manage','savings.read','savings.manage',
  'invoicing.read','invoicing.create','invoicing.update_draft','invoicing.issue','invoicing.cancel','payments.read',
  'accounting.read','accounting.manage','accounting.export','reports.read','reports.export',
  'collaborators.read','collaborators.invite','collaborators.suspend','collaborators.permissions.manage',
  'activity.settings.read','activity.settings.manage','workspace.settings.read','workspace.settings.manage',
  'tax.read','tax.prepare','tax.export'
 ]::text[];
begin
 if actor_id is null then raise exception 'Authentication required' using errcode='42501'; end if;
 if target_workspace_id is null or target_user_id is null then raise exception 'Workspace and target user are required' using errcode='22023'; end if;
 if target_user_id=actor_id then raise exception 'You cannot modify your own permission overrides' using errcode='42501'; end if;
 if target_overrides is null or jsonb_typeof(target_overrides)<>'object' then raise exception 'Permission overrides must be a JSON object' using errcode='22023'; end if;
 select wm.role into actor_workspace_role from public.workspace_members wm join public.workspaces w on w.id=wm.workspace_id
 where wm.workspace_id=target_workspace_id and wm.user_id=actor_id and wm.status='active' and w.status='active';
 if not found then raise exception 'Active workspace membership required' using errcode='42501'; end if;
 if not app_private.has_permission('collaborators.permissions.manage',target_workspace_id,target_activity_id) then
  raise exception 'You are not allowed to manage permissions at this scope' using errcode='42501'; end if;
 for permission_key,permission_value in select e.key,e.value from jsonb_each(target_overrides) e loop
  if not(permission_key=any(allowed_keys)) then raise exception 'Unknown or protected permission key: %',permission_key using errcode='22023'; end if;
  if jsonb_typeof(permission_value)<>'boolean' then raise exception 'Permission values must be boolean: %',permission_key using errcode='22023'; end if;
  if (permission_value#>>'{}')::boolean and not app_private.has_permission(permission_key,target_workspace_id,target_activity_id) then
   raise exception 'You cannot grant a permission you do not possess: %',permission_key using errcode='42501'; end if;
 end loop;
 if target_activity_id is null then
  if actor_workspace_role not in ('owner','admin') then raise exception 'Only workspace owners or admins can manage workspace-level overrides' using errcode='42501'; end if;
  select wm.role,wm.permission_overrides into target_role,old_value from public.workspace_members wm
  where wm.workspace_id=target_workspace_id and wm.user_id=target_user_id for update;
  if not found then raise exception 'Target workspace membership not found' using errcode='P0002'; end if;
  if target_role='owner' then raise exception 'Owner permissions cannot be modified through overrides' using errcode='42501'; end if;
  update public.workspace_members set permission_overrides=target_overrides,updated_at=now()
  where workspace_id=target_workspace_id and user_id=target_user_id;
 else
  if not exists(select 1 from public.business_activities ba where ba.id=target_activity_id and ba.workspace_id=target_workspace_id and ba.status='active') then
   raise exception 'Active activity not found in this workspace' using errcode='P0002'; end if;
  select am.role,am.permission_overrides into target_role,old_value from public.activity_members am
  where am.activity_id=target_activity_id and am.workspace_id=target_workspace_id and am.user_id=target_user_id for update;
  if not found then raise exception 'Target activity membership not found' using errcode='P0002'; end if;
  if actor_workspace_role not in ('owner','admin') and target_role<>'member' then
   raise exception 'Activity managers may only customize permissions for members' using errcode='42501'; end if;
  update public.activity_members set permission_overrides=target_overrides,updated_at=now()
  where activity_id=target_activity_id and workspace_id=target_workspace_id and user_id=target_user_id;
 end if;
 insert into public.permission_audit_logs(workspace_id,activity_id,actor_user_id,target_user_id,action,old_overrides,new_overrides)
 values(target_workspace_id,target_activity_id,actor_id,target_user_id,'permission_overrides.updated',coalesce(old_value,'{}'::jsonb),target_overrides);
end;
$function$;

create or replace function app_private.guard_transaction_write()
returns trigger language plpgsql security definer set search_path=''
as $function$
declare
 actor_id uuid := (select auth.uid());
 internal_write boolean := current_setting('app_private.internal_transaction_write',true)='on';
 validating boolean := current_setting('app_private.validating_transaction',true)='on';
 interspace_posting boolean := current_setting('app_private.interspace_posting',true)='on';
begin
 if tg_op='INSERT' then
  if actor_id is null then raise exception 'Authentication required' using errcode='42501'; end if;
  if new.status<>'draft' then raise exception 'Transactions must be created as drafts' using errcode='23514'; end if;
  if not(app_private.has_permission('transactions.create',new.workspace_id,new.activity_id)
   or (internal_write and (app_private.has_permission('transactions.validate',new.workspace_id,new.activity_id)
    or app_private.has_permission('transactions.reverse',new.workspace_id,new.activity_id)))
   or interspace_posting) then raise exception 'Missing transactions.create permission' using errcode='42501'; end if;
  new.created_by:=actor_id; new.validated_by:=null; new.validated_at:=null; new.created_at:=now(); new.updated_at:=now();
  if new.transaction_type not in ('transfer','reversal') and new.financial_account_id is null then
   raise exception 'A financial account is required' using errcode='23514'; end if;
  return new;
 end if;
 if tg_op='UPDATE' then
  if old.status in ('validated','cancelled') then raise exception 'Validated or cancelled transactions are immutable' using errcode='55000'; end if;
  if new.id<>old.id or new.workspace_id<>old.workspace_id or new.workspace_type<>old.workspace_type
   or new.activity_id is distinct from old.activity_id or new.created_by<>old.created_by or new.created_at<>old.created_at then
   raise exception 'Transaction identity and scope are immutable' using errcode='55000'; end if;
  if new.status='validated' then
   if not validating then raise exception 'Use the transaction validation function' using errcode='42501'; end if;
   if not interspace_posting then
    if old.transaction_type='reversal' then
     if not app_private.has_permission('transactions.reverse',old.workspace_id,old.activity_id) then raise exception 'Missing transactions.reverse permission' using errcode='42501'; end if;
    elsif not app_private.has_permission('transactions.validate',old.workspace_id,old.activity_id) then
     raise exception 'Missing transactions.validate permission' using errcode='42501'; end if;
   end if;
  elsif not app_private.has_permission('transactions.update_draft',old.workspace_id,old.activity_id) then
   raise exception 'Missing transactions.update_draft permission' using errcode='42501'; end if;
  new.updated_at:=now(); return new;
 end if;
 return new;
end;
$function$;
