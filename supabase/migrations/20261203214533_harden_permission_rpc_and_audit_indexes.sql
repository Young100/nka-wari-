
alter function public.set_member_permission_overrides(uuid, uuid, jsonb, uuid)
  set schema app_private;

create or replace function public.set_member_permission_overrides(
  target_workspace_id uuid,
  target_user_id uuid,
  target_overrides jsonb,
  target_activity_id uuid default null
)
returns void
language plpgsql
security invoker
set search_path = ''
as $function$
begin
  perform app_private.set_member_permission_overrides(
    target_workspace_id,
    target_user_id,
    target_overrides,
    target_activity_id
  );
end;
$function$;

grant usage on schema app_private to authenticated;
revoke all on function app_private.set_member_permission_overrides(uuid, uuid, jsonb, uuid)
  from public, anon;
grant execute on function app_private.set_member_permission_overrides(uuid, uuid, jsonb, uuid)
  to authenticated;

revoke all on function public.set_member_permission_overrides(uuid, uuid, jsonb, uuid)
  from public, anon;
grant execute on function public.set_member_permission_overrides(uuid, uuid, jsonb, uuid)
  to authenticated;

create index if not exists permission_audit_logs_activity_workspace_idx
  on public.permission_audit_logs(activity_id, workspace_id);
create index if not exists permission_audit_logs_actor_idx
  on public.permission_audit_logs(actor_user_id);
create index if not exists permission_audit_logs_target_idx
  on public.permission_audit_logs(target_user_id);
