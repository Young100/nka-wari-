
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
  insert into public.financial_overdraft_settings(workspace_id,activity_id,allow_overdraft,updated_by)
  values(target_workspace_id,null,target_allow_overdraft,actor_id)
  on conflict (workspace_id) where activity_id is null
  do update set allow_overdraft=excluded.allow_overdraft,updated_by=excluded.updated_by,updated_at=now();
 else
  if not exists(select 1 from public.business_activities a where a.id=target_activity_id
    and a.workspace_id=target_workspace_id and a.status='active') then
   raise exception 'Active activity not found in this workspace' using errcode='P0002'; end if;
  if not app_private.has_permission('activity.settings.manage',target_workspace_id,target_activity_id) then
   raise exception 'Missing activity settings permission' using errcode='42501'; end if;
  insert into public.financial_overdraft_settings(workspace_id,activity_id,allow_overdraft,updated_by)
  values(target_workspace_id,target_activity_id,target_allow_overdraft,actor_id)
  on conflict (workspace_id,activity_id) where activity_id is not null
  do update set allow_overdraft=excluded.allow_overdraft,updated_by=excluded.updated_by,updated_at=now();
 end if;
 return jsonb_build_object('workspace_id',target_workspace_id,'activity_id',target_activity_id,
  'allow_overdraft',target_allow_overdraft);
end;
$function$;

drop trigger guard_internal_transfer_overdraft on public.transactions;
create trigger zz_guard_internal_transfer_overdraft
 before update of status on public.transactions
 for each row execute function app_private.guard_transfer_overdraft();
