
create table public.financial_overdraft_settings (
 id uuid primary key default gen_random_uuid(),
 workspace_id uuid not null references public.workspaces(id) on delete cascade,
 activity_id uuid,
 allow_overdraft boolean not null default false,
 updated_by uuid not null references auth.users(id) on delete restrict,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now(),
 constraint financial_overdraft_settings_scope_check check (
  activity_id is null or true
 ),
 constraint financial_overdraft_settings_activity_fk
  foreign key (activity_id,workspace_id)
  references public.business_activities(id,workspace_id) on delete cascade
);
create unique index financial_overdraft_settings_workspace_uidx
 on public.financial_overdraft_settings(workspace_id) where activity_id is null;
create unique index financial_overdraft_settings_activity_uidx
 on public.financial_overdraft_settings(workspace_id,activity_id) where activity_id is not null;

alter table public.financial_overdraft_settings enable row level security;
create policy financial_overdraft_settings_read
 on public.financial_overdraft_settings for select to authenticated
 using (app_private.has_permission('accounts.read',workspace_id,activity_id));
revoke all on public.financial_overdraft_settings from anon,authenticated;
grant select on public.financial_overdraft_settings to authenticated;
grant all on public.financial_overdraft_settings to service_role;

create or replace function app_private.is_overdraft_allowed(
 target_workspace_id uuid,target_activity_id uuid default null
) returns boolean language sql stable security definer set search_path=''
as $function$
 select coalesce(
  (select s.allow_overdraft from public.financial_overdraft_settings s
   where s.workspace_id=target_workspace_id and s.activity_id=target_activity_id),
  (select s.allow_overdraft from public.financial_overdraft_settings s
   where s.workspace_id=target_workspace_id and s.activity_id is null),
  false
 );
$function$;

create or replace function app_private.set_overdraft_policy(
 target_workspace_id uuid,target_allow_overdraft boolean,target_activity_id uuid default null
) returns jsonb language plpgsql security definer set search_path=''
as $function$
declare actor_id uuid := (select auth.uid());
begin
 if actor_id is null then raise exception 'Authentication required' using errcode='42501'; end if;
 if target_workspace_id is null or target_allow_overdraft is null then
  raise exception 'Workspace and policy value are required' using errcode='22023'; end if;
 if target_activity_id is null then
  if not app_private.has_permission('workspace.settings.manage',target_workspace_id,null) then
   raise exception 'Missing workspace settings permission' using errcode='42501'; end if;
 else
  if not exists(select 1 from public.business_activities a where a.id=target_activity_id
    and a.workspace_id=target_workspace_id and a.status='active') then
   raise exception 'Active activity not found in this workspace' using errcode='P0002'; end if;
  if not app_private.has_permission('activity.settings.manage',target_workspace_id,target_activity_id) then
   raise exception 'Missing activity settings permission' using errcode='42501'; end if;
 end if;
 insert into public.financial_overdraft_settings(workspace_id,activity_id,allow_overdraft,updated_by)
 values(target_workspace_id,target_activity_id,target_allow_overdraft,actor_id)
 on conflict (workspace_id) where activity_id is null
 do update set allow_overdraft=excluded.allow_overdraft,updated_by=excluded.updated_by,updated_at=now();
 if target_activity_id is not null then
  insert into public.financial_overdraft_settings(workspace_id,activity_id,allow_overdraft,updated_by)
  values(target_workspace_id,target_activity_id,target_allow_overdraft,actor_id)
  on conflict (workspace_id,activity_id) where activity_id is not null
  do update set allow_overdraft=excluded.allow_overdraft,updated_by=excluded.updated_by,updated_at=now();
 end if;
 return jsonb_build_object('workspace_id',target_workspace_id,'activity_id',target_activity_id,
  'allow_overdraft',target_allow_overdraft);
end;
$function$;

create or replace function app_private.guard_transfer_overdraft()
returns trigger language plpgsql security definer set search_path=''
as $function$
declare
 account_row public.financial_accounts%rowtype;
 posted_balance numeric(20,4);
 reserved_amount numeric(20,4);
 required_amount numeric(20,4);
begin
 if tg_table_name='interspace_transfers' and tg_op='INSERT' then
  select * into account_row from public.financial_accounts where id=new.source_account_id;
  if not found then raise exception 'Source account not found' using errcode='23503'; end if;
  if not app_private.is_overdraft_allowed(account_row.workspace_id,account_row.activity_id) then
   posted_balance:=app_private.get_account_balance(account_row.id);
   reserved_amount:=app_private.get_account_reserved_outgoing(account_row.id);
   required_amount:=new.source_amount+new.fee_amount;
   if posted_balance-reserved_amount<required_amount then
    raise exception 'Insufficient available balance for this interspace transfer' using errcode='23514';
   end if;
  end if;
  return new;
 end if;

 if tg_table_name='transactions' and tg_op='UPDATE'
  and new.status='validated' and old.status is distinct from new.status
  and new.transaction_type='transfer' then
  if new.interspace_transfer_id is not null then
   return new;
  end if;
  select * into account_row from public.financial_accounts where id=new.financial_account_id;
  if not found then raise exception 'Source account not found' using errcode='23503'; end if;
  if not app_private.is_overdraft_allowed(account_row.workspace_id,account_row.activity_id) then
   posted_balance:=app_private.get_account_balance(account_row.id);
   reserved_amount:=app_private.get_account_reserved_outgoing(account_row.id);
   required_amount:=new.amount+coalesce(new.fee_amount,0);
   if posted_balance-reserved_amount<required_amount then
    raise exception 'Insufficient available balance for this transfer' using errcode='23514';
   end if;
  end if;
 end if;
 return new;
end;
$function$;

create trigger guard_interspace_transfer_overdraft
 before insert on public.interspace_transfers
 for each row execute function app_private.guard_transfer_overdraft();

create trigger guard_internal_transfer_overdraft
 before update of status on public.transactions
 for each row execute function app_private.guard_transfer_overdraft();

revoke all on function app_private.is_overdraft_allowed(uuid,uuid) from public,anon;
revoke all on function app_private.set_overdraft_policy(uuid,boolean,uuid) from public,anon;
revoke all on function app_private.guard_transfer_overdraft() from public,anon,authenticated;
grant execute on function app_private.is_overdraft_allowed(uuid,uuid) to authenticated,service_role;
grant execute on function app_private.set_overdraft_policy(uuid,boolean,uuid) to authenticated;
