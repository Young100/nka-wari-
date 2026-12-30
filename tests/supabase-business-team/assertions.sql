do $business_team_test$
declare
  owner_id uuid := '20000000-0000-0000-0000-000000000001';
  admin_id uuid := '20000000-0000-0000-0000-000000000002';
  admin_two_id uuid := '20000000-0000-0000-0000-000000000007';
  invitee_id uuid := '20000000-0000-0000-0000-000000000003';
  other_id uuid := '20000000-0000-0000-0000-000000000004';
  unverified_id uuid := '20000000-0000-0000-0000-000000000005';
  owner_two_id uuid := '20000000-0000-0000-0000-000000000006';
  v_workspace_id uuid := '30000000-0000-0000-0000-000000000001';
  other_workspace_id uuid := '30000000-0000-0000-0000-000000000002';
  activity_one uuid := '40000000-0000-4000-8000-000000000001';
  activity_two uuid := '40000000-0000-4000-8000-000000000002';
  other_activity uuid := '40000000-0000-4000-8000-000000000003';
  first_invitation uuid;
  invitation_id uuid;
  admin_invitation uuid;
  owner_admin_invitation uuid;
  mismatch_invitation uuid;
  unverified_invitation uuid;
  result_json jsonb;
  invitation_count integer;
  error_message text;
begin
  insert into auth.users(id,email,email_confirmed_at) values
    (owner_id,'owner@example.com',now()),
    (admin_id,'admin@example.com',now()),
    (invitee_id,'invitee@example.com',now()),
    (other_id,'other@example.com',now()),
    (unverified_id,'unverified@example.com',null),
    (owner_two_id,'owner-two@example.com',now()),
    (admin_two_id,'admin-two@example.com',now())
  on conflict(id) do update set email=excluded.email,email_confirmed_at=excluded.email_confirmed_at;

  insert into public.workspaces(id,type,status) values
    (v_workspace_id,'business','active'),(other_workspace_id,'business','active')
  on conflict do nothing;
  insert into public.business_activities(id,workspace_id,status,name) values
    (activity_one,v_workspace_id,'active','Commerce'),
    (activity_two,v_workspace_id,'active','Services'),
    (other_activity,other_workspace_id,'active','Autre espace')
  on conflict(id) do update set name=excluded.name,status=excluded.status;

  insert into public.workspace_members(workspace_id,user_id,role,status) values
    (v_workspace_id,owner_id,'owner','active'),
    (v_workspace_id,admin_id,'admin','active'),
    (other_workspace_id,owner_two_id,'owner','active'),
    (v_workspace_id,admin_two_id,'admin','active')
  on conflict(workspace_id,user_id) do nothing;
  insert into public.activity_members(activity_id,workspace_id,user_id,role,status) values
    (activity_one,v_workspace_id,admin_two_id,'manager','active')
  on conflict(activity_id,user_id) do nothing;
  insert into public.user_profiles(id,display_name) values
    (owner_id,'Propriétaire'),(admin_id,'Administrateur'),(invitee_id,'Invité')
  on conflict(id) do nothing;

  perform set_config('request.jwt.claim.sub',owner_id::text,true);

  -- Workspace owner can invite an accountant scoped to selected activities.
  result_json:=public.create_business_workspace_invitation(
    v_workspace_id,'Invitee@Example.com','accountant',
    jsonb_build_array(
      jsonb_build_object('activityId',activity_one,'role','accountant'),
      jsonb_build_object('activityId',activity_two,'role','manager')
    ),
    repeat('a',64),now()+interval '7 days'
  );
  first_invitation:=(result_json->>'invitation_id')::uuid;
  if result_json ? 'token_hash' then raise exception 'Raw invitation response must not expose token hash'; end if;

  -- Reissuing an invitation invalidates the older token and leaves one pending invite.
  result_json:=public.create_business_workspace_invitation(
    v_workspace_id,'invitee@example.com','accountant',
    jsonb_build_array(
      jsonb_build_object('activityId',activity_one,'role','accountant'),
      jsonb_build_object('activityId',activity_two,'role','manager')
    ),
    repeat('b',64),now()+interval '7 days'
  );
  invitation_id:=(result_json->>'invitation_id')::uuid;
  if (select status from public.business_workspace_invitations where id=first_invitation)<>'revoked' then
    raise exception 'Reissuing an invitation must revoke the previous token';
  end if;

  result_json:=public.list_business_workspace_team(v_workspace_id);
  if jsonb_array_length(result_json->'members')<>3
    or jsonb_array_length(result_json->'invitations')<>1
    or position('token_hash' in result_json::text)>0 then
    raise exception 'Team listing must return scoped members and safe pending invitation metadata only';
  end if;

  -- Enforce the Worker assignment cap at the database RPC boundary too.
  begin
    perform public.create_business_workspace_invitation(
      v_workspace_id,'too-many-activities@example.com','member',
      (select jsonb_agg(jsonb_build_object('activityId',activity_one,'role','member'))
       from generate_series(1,51)),
      repeat('8',64),now()+interval '7 days'
    );
    raise exception 'An invitation with more than 50 activity assignments was unexpectedly accepted';
  exception when sqlstate '22023' then
    get stacked diagnostics error_message = message_text;
    if position('50 activities' in error_message)=0 then raise; end if;
  end;

  -- Only the owner may issue or revoke administrator invitations.
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  result_json:=public.create_business_workspace_invitation(
    v_workspace_id,'pending-admin@example.com','admin','[]'::jsonb,
    repeat('2',64),now()+interval '7 days'
  );
  owner_admin_invitation:=(result_json->>'invitation_id')::uuid;
  perform set_config('request.jwt.claim.sub',admin_id::text,true);
  begin
    perform public.create_business_workspace_invitation(
      v_workspace_id,'pending-admin@example.com','member',
      jsonb_build_array(jsonb_build_object('activityId',activity_one,'role','member')),
      repeat('7',64),now()+interval '7 days'
    );
    raise exception 'Workspace administrator unexpectedly replaced an owner administrator invitation';
  exception when sqlstate '42501' then null;
  end;
  if (select status from public.business_workspace_invitations where id=owner_admin_invitation)<>'pending' then
    raise exception 'A non-owner administrator replaced the owner administrator invitation';
  end if;
  begin
    perform public.create_business_workspace_invitation(
      v_workspace_id,'other@example.com','admin','[]'::jsonb,
      repeat('c',64),now()+interval '7 days'
    );
    raise exception 'Workspace administrator unexpectedly invited another administrator';
  exception when sqlstate '42501' then null;
  end;
  begin
    perform public.revoke_business_workspace_invitation(v_workspace_id,owner_admin_invitation);
    raise exception 'Workspace administrator unexpectedly revoked an administrator invitation';
  exception when sqlstate '42501' then null;
  end;
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  perform public.revoke_business_workspace_invitation(v_workspace_id,owner_admin_invitation);

  perform set_config('request.jwt.claim.sub',admin_id::text,true);
  result_json:=public.create_business_workspace_invitation(
    v_workspace_id,'other@example.com','member',
    jsonb_build_array(jsonb_build_object('activityId',activity_one,'role','member')),
    repeat('d',64),now()+interval '7 days'
  );
  admin_invitation:=(result_json->>'invitation_id')::uuid;
  perform public.revoke_business_workspace_invitation(v_workspace_id,admin_invitation);
  if (select status from public.business_workspace_invitations where id=admin_invitation)<>'revoked' then
    raise exception 'Administrator could not revoke a pending invitation';
  end if;

  -- Invite acceptance requires a confirmed, matching email and creates all activity assignments atomically.
  perform set_config('request.jwt.claim.sub',invitee_id::text,true);
  result_json:=public.accept_business_workspace_invitation(repeat('b',64));
  if (result_json->>'workspace_id')::uuid<>v_workspace_id or result_json->>'role'<>'accountant'
    or jsonb_array_length(result_json->'activity_ids')<>2 then
    raise exception 'Invitation acceptance returned an unexpected workspace scope';
  end if;
  if not exists(select 1 from public.workspace_members where workspace_id=v_workspace_id and user_id=invitee_id and role='accountant' and status='active')
    or not exists(select 1 from public.activity_members where workspace_id=v_workspace_id and activity_id=activity_one and user_id=invitee_id and role='accountant')
    or not exists(select 1 from public.activity_members where workspace_id=v_workspace_id and activity_id=activity_two and user_id=invitee_id and role='manager') then
    raise exception 'Invitation acceptance did not create the expected member and activity assignments';
  end if;
  if not app_private.has_permission('transactions.read',v_workspace_id,activity_one)
    or not app_private.has_permission('budgets.manage',v_workspace_id,activity_two)
    or app_private.has_permission('collaborators.invite',v_workspace_id,null) then
    raise exception 'Accepted activity roles did not produce the expected permission scope';
  end if;
  begin
    perform public.accept_business_workspace_invitation(repeat('b',64));
    raise exception 'An accepted invitation unexpectedly remained reusable';
  exception when sqlstate '22023' then null;
  end;
  begin
    perform public.accept_business_workspace_invitation(repeat('a',64));
    raise exception 'A superseded invitation token unexpectedly remained valid';
  exception when sqlstate '22023' then null;
  end;

  -- A non-admin member cannot list or invite collaborators.
  begin
    perform public.list_business_workspace_team(v_workspace_id);
    raise exception 'A member without collaborators.read unexpectedly listed the team';
  exception when sqlstate '42501' then null;
  end;
  begin
    perform public.create_business_workspace_invitation(
      v_workspace_id,'other@example.com','member',
      jsonb_build_array(jsonb_build_object('activityId',activity_one,'role','member')),
      repeat('e',64),now()+interval '7 days'
    );
    raise exception 'A member without collaborators.invite unexpectedly created an invitation';
  exception when sqlstate '42501' then null;
  end;

  -- Owner can suspend/reactivate, change roles and activity access; every action is audited.
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  perform public.set_business_workspace_member_status(v_workspace_id,invitee_id,'suspended');
  -- Permission checks evaluate the current JWT subject, so switch to the suspended member.
  perform set_config('request.jwt.claim.sub',invitee_id::text,true);
  if app_private.has_permission('transactions.read',v_workspace_id,activity_one) then
    raise exception 'Suspended workspace member retained activity permissions';
  end if;
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  perform public.set_business_workspace_member_status(v_workspace_id,invitee_id,'active');
  perform public.set_business_workspace_member_role(v_workspace_id,invitee_id,'member');
  perform public.set_business_activity_member_role(v_workspace_id,invitee_id,activity_one,'manager');
  -- Effective permissions must be evaluated as the target member, not the owner administering them.
  perform set_config('request.jwt.claim.sub',invitee_id::text,true);
  if not app_private.has_permission('budgets.manage',v_workspace_id,activity_one) then
    raise exception 'Updated activity manager role did not grant its expected permission';
  end if;

  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  perform public.set_member_permission_overrides(
    v_workspace_id,invitee_id,jsonb_build_object('transactions.read',false),activity_one
  );
  perform set_config('request.jwt.claim.sub',invitee_id::text,true);
  if app_private.has_permission('transactions.read',v_workspace_id,activity_one) then
    raise exception 'Explicit deny override was not enforced';
  end if;
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  perform public.set_member_permission_overrides(v_workspace_id,invitee_id,'{}'::jsonb,activity_one);
  perform set_config('request.jwt.claim.sub',invitee_id::text,true);
  if not app_private.has_permission('transactions.read',v_workspace_id,activity_one) then
    raise exception 'Clearing a permission override did not restore the activity role default';
  end if;
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  perform public.set_business_activity_member_role(v_workspace_id,invitee_id,activity_two,null);
  perform set_config('request.jwt.claim.sub',invitee_id::text,true);
  if app_private.has_permission('budgets.manage',v_workspace_id,activity_two) then
    raise exception 'Removed activity assignment retained permissions';
  end if;
  perform set_config('request.jwt.claim.sub',owner_id::text,true);

  -- Only the owner can grant administrator status or modify an existing administrator.
  perform public.set_business_workspace_member_role(v_workspace_id,invitee_id,'admin');
  perform public.set_business_workspace_member_role(v_workspace_id,invitee_id,'member');
  perform set_config('request.jwt.claim.sub',admin_id::text,true);
  begin
    perform public.set_business_activity_member_role(v_workspace_id,admin_two_id,activity_one,'member');
    raise exception 'Administrator unexpectedly modified a peer administrator activity assignment';
  exception when sqlstate '42501' then null;
  end;
  begin
    perform public.set_member_permission_overrides(
      v_workspace_id,admin_two_id,jsonb_build_object('transactions.read',false),null
    );
    raise exception 'Administrator unexpectedly modified peer administrator workspace permissions';
  exception when sqlstate '42501' then null;
  end;
  begin
    perform public.set_member_permission_overrides(
      v_workspace_id,admin_two_id,jsonb_build_object('transactions.read',false),activity_one
    );
    raise exception 'Administrator unexpectedly modified peer administrator activity permissions';
  exception when sqlstate '42501' then null;
  end;
  begin
    perform public.set_member_permission_overrides(
      v_workspace_id,invitee_id,jsonb_build_object('subscriptions.manage',true),null
    );
    raise exception 'Administrator unexpectedly customized the owner-only subscription permission';
  exception when sqlstate '22023' then null;
  end;
  begin
    perform public.set_member_permission_overrides(
      v_workspace_id,invitee_id,jsonb_build_object('unknown.permission',false),null
    );
    raise exception 'Unknown permission key was unexpectedly accepted';
  exception when sqlstate '22023' then null;
  end;

  -- Subscription management is not a customizable override, even by the owner.
  begin
    perform public.set_member_permission_overrides(
      v_workspace_id,admin_two_id,jsonb_build_object('subscriptions.manage',false),null
    );
    raise exception 'Owner unexpectedly customized the owner-only subscription permission';
  exception when sqlstate '22023' then null;
  end;

  -- The owner retains the ability to manage an administrator's overrides.
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  perform public.set_member_permission_overrides(
    v_workspace_id,admin_two_id,jsonb_build_object('transactions.read',false),null
  );
  perform set_config('request.jwt.claim.sub',admin_two_id::text,true);
  if app_private.has_permission('transactions.read',v_workspace_id,null) then
    raise exception 'Owner-set administrator permission deny was not enforced';
  end if;
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  perform public.set_member_permission_overrides(v_workspace_id,admin_two_id,'{}'::jsonb,null);

  perform set_config('request.jwt.claim.sub',admin_id::text,true);
  begin
    perform public.set_business_workspace_member_role(v_workspace_id,invitee_id,'admin');
    raise exception 'Administrator unexpectedly promoted a member to administrator';
  exception when sqlstate '42501' then null;
  end;
  begin
    perform public.set_business_workspace_member_status(v_workspace_id,owner_id,'suspended');
    raise exception 'Administrator unexpectedly suspended the workspace owner';
  exception when sqlstate '42501' then null;
  end;

  -- Invite acceptance rejects email mismatches and unverified accounts.
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  result_json:=public.create_business_workspace_invitation(
    v_workspace_id,'other@example.com','member',
    jsonb_build_array(jsonb_build_object('activityId',activity_one,'role','member')),
    repeat('f',64),now()+interval '7 days'
  );
  mismatch_invitation:=(result_json->>'invitation_id')::uuid;
  perform set_config('request.jwt.claim.sub',invitee_id::text,true);
  begin
    perform public.accept_business_workspace_invitation(repeat('f',64));
    raise exception 'Invitation accepted by an account with a different email';
  exception when sqlstate '42501' then null;
  end;
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  result_json:=public.create_business_workspace_invitation(
    v_workspace_id,'unverified@example.com','member',
    jsonb_build_array(jsonb_build_object('activityId',activity_one,'role','member')),
    repeat('1',64),now()+interval '7 days'
  );
  insert into public.business_workspace_invitations(
    workspace_id,email,role,activity_assignments,token_hash,status,invited_by,expires_at
  ) values(
    v_workspace_id,'owner-two@example.com','member',
    jsonb_build_array(jsonb_build_object('activityId',activity_one,'role','member')),
    repeat('9',64),'pending',owner_id,now()-interval '1 minute'
  );
  perform set_config('request.jwt.claim.sub',owner_two_id::text,true);
  begin
    perform public.accept_business_workspace_invitation(repeat('9',64));
    raise exception 'An expired invitation unexpectedly remained valid';
  exception when sqlstate '22023' then null;
  end;
  perform set_config('request.jwt.claim.sub',unverified_id::text,true);
  begin
    perform public.accept_business_workspace_invitation(repeat('1',64));
    raise exception 'Unverified email unexpectedly accepted an invitation';
  exception when sqlstate '42501' then null;
  end;

  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  perform public.revoke_business_workspace_invitation(v_workspace_id,mismatch_invitation);
  perform public.revoke_business_workspace_invitation(v_workspace_id,(result_json->>'invitation_id')::uuid);

  if (select count(*) from public.permission_audit_logs where workspace_id=v_workspace_id)<5 then
    raise exception 'Member and permission changes were not written to the audit log';
  end if;
  if app_private.has_permission('collaborators.read',other_workspace_id,null) then
    raise exception 'Workspace membership leaked across workspace boundaries';
  end if;
end;
$business_team_test$;

do $business_team_privileges$
declare
  function_name text;
begin
  if not (select relrowsecurity from pg_class where oid='public.business_workspace_invitations'::regclass)
    or not (select relrowsecurity from pg_class where oid='public.workspace_members'::regclass)
    or not (select relrowsecurity from pg_class where oid='public.activity_members'::regclass) then
    raise exception 'RLS must remain enabled on invitations and membership tables';
  end if;
  if has_table_privilege('authenticated','public.business_workspace_invitations','SELECT')
    or has_table_privilege('authenticated','public.business_workspace_invitations','INSERT')
    or has_table_privilege('anon','public.business_workspace_invitations','SELECT')
    or has_table_privilege('authenticated','public.workspace_members','INSERT')
    or has_table_privilege('authenticated','public.workspace_members','UPDATE')
    or has_table_privilege('authenticated','public.workspace_members','DELETE')
    or has_table_privilege('authenticated','public.activity_members','INSERT')
    or has_table_privilege('authenticated','public.activity_members','UPDATE')
    or has_table_privilege('authenticated','public.activity_members','DELETE') then
    raise exception 'Direct Data API writes or invitation table reads must be denied';
  end if;
  if not has_table_privilege('authenticated','public.workspace_members','SELECT')
    or not has_table_privilege('authenticated','public.activity_members','SELECT') then
    raise exception 'Existing RLS-protected membership SELECT paths must remain available';
  end if;

  foreach function_name in array array[
    'public.list_business_workspace_team(uuid)',
    'public.create_business_workspace_invitation(uuid,text,text,jsonb,text,timestamptz)',
    'public.accept_business_workspace_invitation(text)',
    'public.revoke_business_workspace_invitation(uuid,uuid)',
    'public.set_business_workspace_member_status(uuid,uuid,text)',
    'public.set_business_workspace_member_role(uuid,uuid,text)',
    'public.set_business_activity_member_role(uuid,uuid,uuid,text)'
  ] loop
    if has_function_privilege('anon',function_name,'EXECUTE')
      or not has_function_privilege('authenticated',function_name,'EXECUTE') then
      raise exception 'Unexpected RPC execution grants: %',function_name;
    end if;
    if not exists(
      select 1 from pg_proc p where p.oid=function_name::regprocedure
        and p.prosecdef and p.proconfig @> array['search_path=""']
    ) then
      raise exception 'RPC must be SECURITY DEFINER with an empty search_path: %',function_name;
    end if;
  end loop;
  if not has_function_privilege('authenticated','public.set_member_permission_overrides(uuid,uuid,jsonb,uuid)','EXECUTE')
    or has_function_privilege('anon','public.set_member_permission_overrides(uuid,uuid,jsonb,uuid)','EXECUTE') then
    raise exception 'Existing guarded permission override RPC must remain authenticated-only';
  end if;
end;
$business_team_privileges$;

select 'business workspace team SQL integration tests passed' as result;
