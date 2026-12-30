-- Business workspace collaboration: invitation lifecycle, member administration and activity access.
-- Invitations are application-level tokens; no Supabase service_role or Auth Admin API is used.
-- Only SHA-256 token hashes are stored. Invite acceptance requires a confirmed matching Auth email.

create table if not exists public.business_workspace_invitations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  email text not null check (email = lower(btrim(email)) and char_length(email) between 5 and 254),
  role text not null check (role in ('admin','accountant','member')),
  activity_assignments jsonb not null default '[]'::jsonb check (jsonb_typeof(activity_assignments)='array'),
  token_hash text not null unique check (token_hash ~ '^[a-f0-9]{64}$'),
  status text not null default 'pending' check (status in ('pending','accepted','revoked','expired')),
  invited_by uuid not null references auth.users(id) on delete restrict,
  accepted_by uuid references auth.users(id) on delete restrict,
  accepted_at timestamptz,
  revoked_by uuid references auth.users(id) on delete restrict,
  revoked_at timestamptz,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists business_workspace_invitations_pending_email_uq
  on public.business_workspace_invitations(workspace_id,email) where status='pending';
create index if not exists business_workspace_invitations_workspace_created_idx
  on public.business_workspace_invitations(workspace_id,created_at desc);

alter table public.business_workspace_invitations enable row level security;
revoke all on public.business_workspace_invitations from public,anon,authenticated;

-- Keep the existing RLS-protected SELECT paths, but prevent direct membership writes.
revoke all on public.workspace_members from public,anon,authenticated;
grant select on public.workspace_members to authenticated;
revoke all on public.activity_members from public,anon,authenticated;
grant select on public.activity_members to authenticated;

create or replace function public.list_business_workspace_team(target_workspace_id uuid)
returns jsonb
language plpgsql security definer
set search_path to ''
as $$
declare
  actor_id uuid := (select auth.uid());
  members_json jsonb;
  invitations_json jsonb;
begin
  if actor_id is null then raise exception 'Authentication required' using errcode='42501'; end if;
  if not exists(select 1 from public.workspaces w where w.id=target_workspace_id and w.type='business' and w.status='active')
    or not app_private.has_permission('collaborators.read',target_workspace_id,null) then
    raise exception 'Collaborator read permission required' using errcode='42501';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id',wm.user_id,
    'user_id',wm.user_id,
    'workspace_id',wm.workspace_id,
    'email',coalesce(au.email,''),
    'full_name',coalesce(nullif(btrim(up.display_name),''),nullif(split_part(coalesce(au.email,''),'@',1),''),'Collaborateur'),
    'avatar_path',up.avatar_path,
    'role',wm.role,
    'status',wm.status,
    'joined_at',wm.joined_at,
    'workspace_permission_overrides',wm.permission_overrides,
    'activity_assignments',coalesce((
      select jsonb_agg(jsonb_build_object(
        'activity_id',am.activity_id,
        'activity_name',ba.name,
        'role',am.role,
        'status',am.status,
        'permission_overrides',am.permission_overrides
      ) order by ba.name,am.activity_id)
      from public.activity_members am
      join public.business_activities ba on ba.id=am.activity_id and ba.workspace_id=am.workspace_id
      where am.workspace_id=wm.workspace_id and am.user_id=wm.user_id
    ),'[]'::jsonb)
  ) order by case wm.role when 'owner' then 0 when 'admin' then 1 else 2 end,lower(coalesce(au.email,'')),wm.user_id),'[]'::jsonb)
  into members_json
  from public.workspace_members wm
  join auth.users au on au.id=wm.user_id
  left join public.user_profiles up on up.id=wm.user_id
  where wm.workspace_id=target_workspace_id;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id',i.id,'workspace_id',i.workspace_id,'email',i.email,'role',i.role,
    'activity_assignments',i.activity_assignments,
    'status',case when i.status='pending' and i.expires_at<=now() then 'expired' else i.status end,
    'expires_at',i.expires_at,'invited_by',i.invited_by,'created_at',i.created_at
  ) order by i.created_at desc,i.id),'[]'::jsonb)
  into invitations_json
  from public.business_workspace_invitations i
  where i.workspace_id=target_workspace_id and i.status in ('pending','expired');

  return jsonb_build_object(
    'members',members_json,
    'invitations',invitations_json,
    'capabilities',jsonb_build_object(
      'invite',app_private.has_permission('collaborators.invite',target_workspace_id,null),
      'suspend',app_private.has_permission('collaborators.suspend',target_workspace_id,null),
      'manage_permissions',app_private.has_permission('collaborators.permissions.manage',target_workspace_id,null),
      'manage_administrators',exists(select 1 from public.workspace_members wm where wm.workspace_id=target_workspace_id and wm.user_id=actor_id and wm.role='owner' and wm.status='active')
    )
  );
end;
$$;

create or replace function public.create_business_workspace_invitation(
  target_workspace_id uuid,
  target_email text,
  target_role text,
  target_activity_assignments jsonb,
  target_token_hash text,
  target_expires_at timestamptz
) returns jsonb
language plpgsql security definer
set search_path to ''
as $$
declare
  actor_id uuid := (select auth.uid());
  actor_role text;
  clean_email text := lower(btrim(coalesce(target_email,'')));
  invitation_id uuid;
  assignment jsonb;
  assignment_activity_id uuid;
  assignment_role text;
  assignment_count integer;
begin
  if actor_id is null then raise exception 'Authentication required' using errcode='42501'; end if;
  if target_workspace_id is null or clean_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    or char_length(clean_email)>254
    or target_role is null or target_role not in ('admin','accountant','member')
    or target_token_hash is null or target_token_hash !~ '^[a-f0-9]{64}$'
    or target_expires_at is null or target_expires_at<=now()
    or target_expires_at>now()+interval '8 days'
    or target_activity_assignments is null or jsonb_typeof(target_activity_assignments)<>'array' then
    raise exception 'Invalid invitation payload' using errcode='22023';
  end if;

  select wm.role into actor_role
  from public.workspace_members wm
  join public.workspaces w on w.id=wm.workspace_id
  where wm.workspace_id=target_workspace_id and wm.user_id=actor_id
    and wm.status='active' and w.type='business' and w.status='active';
  if not found or not app_private.has_permission('collaborators.invite',target_workspace_id,null) then
    raise exception 'Collaborator invitation permission required' using errcode='42501';
  end if;
  if target_role='admin' and actor_role<>'owner' then
    raise exception 'Only the workspace owner can invite an administrator' using errcode='42501';
  end if;

  assignment_count:=jsonb_array_length(target_activity_assignments);
  if assignment_count>50
    or (target_role='admin' and assignment_count<>0)
    or (target_role<>'admin' and assignment_count=0) then
    raise exception 'Select between one and 50 activities for non-administrator members; administrators receive workspace access' using errcode='22023';
  end if;

  if exists(
    select 1 from jsonb_array_elements(target_activity_assignments) e(value)
    where jsonb_typeof(e.value)<>'object'
      or coalesce(e.value->>'activityId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      or coalesce(e.value->>'role','') not in ('manager','accountant','member')
  ) then
    raise exception 'Invalid activity assignment' using errcode='22023';
  end if;
  if exists(
    select 1 from jsonb_array_elements(target_activity_assignments) e(value)
    group by lower(e.value->>'activityId') having count(*)>1
  ) then
    raise exception 'Duplicate activity assignment' using errcode='22023';
  end if;
  if exists(
    select 1 from jsonb_array_elements(target_activity_assignments) e(value)
    left join public.business_activities a
      on a.id=(e.value->>'activityId')::uuid and a.workspace_id=target_workspace_id and a.status='active'
    where a.id is null
  ) then
    raise exception 'An assigned activity is unavailable in this workspace' using errcode='22023';
  end if;

  if exists(
    select 1 from public.workspace_members wm
    join auth.users au on au.id=wm.user_id
    where wm.workspace_id=target_workspace_id and lower(au.email)=clean_email
  ) then
    raise exception 'This email already belongs to a workspace member' using errcode='23505';
  end if;

  if actor_role<>'owner' and exists(
    select 1 from public.business_workspace_invitations i
    where i.workspace_id=target_workspace_id and i.email=clean_email
      and i.status='pending' and i.role='admin' and i.expires_at>now()
  ) then
    raise exception 'Only the workspace owner can replace an administrator invitation' using errcode='42501';
  end if;

  update public.business_workspace_invitations
  set status='expired',updated_at=now()
  where workspace_id=target_workspace_id and status='pending' and expires_at<=now();

  update public.business_workspace_invitations
  set status='revoked',revoked_by=actor_id,revoked_at=now(),updated_at=now()
  where workspace_id=target_workspace_id and email=clean_email and status='pending';

  insert into public.business_workspace_invitations(
    workspace_id,email,role,activity_assignments,token_hash,status,invited_by,expires_at
  ) values(
    target_workspace_id,clean_email,target_role,target_activity_assignments,
    target_token_hash,'pending',actor_id,target_expires_at
  ) returning id into invitation_id;

  return jsonb_build_object(
    'invitation_id',invitation_id,'email',clean_email,'role',target_role,
    'activity_assignments',target_activity_assignments,'expires_at',target_expires_at
  );
end;
$$;

create or replace function public.accept_business_workspace_invitation(target_token_hash text)
returns jsonb
language plpgsql security definer
set search_path to ''
as $$
declare
  actor_id uuid := (select auth.uid());
  actor_email text;
  invitation public.business_workspace_invitations%rowtype;
  assignment jsonb;
  activity_id uuid;
  activity_role text;
  activity_ids jsonb := '[]'::jsonb;
begin
  if actor_id is null then raise exception 'Authentication required' using errcode='42501'; end if;
  if target_token_hash is null or target_token_hash !~ '^[a-f0-9]{64}$' then
    raise exception 'Invalid invitation token' using errcode='22023';
  end if;

  select lower(u.email) into actor_email
  from auth.users u where u.id=actor_id and u.email_confirmed_at is not null;
  if actor_email is null then
    raise exception 'Confirm your email address before accepting an invitation' using errcode='42501';
  end if;

  select * into invitation from public.business_workspace_invitations
  where token_hash=target_token_hash for update;
  if not found or invitation.status<>'pending' or invitation.expires_at<=now() then
    raise exception 'Invitation is invalid, expired or already used' using errcode='22023';
  end if;
  if actor_email<>invitation.email then
    raise exception 'Sign in with the email address to which this invitation was sent' using errcode='42501';
  end if;
  if not exists(select 1 from public.workspaces w where w.id=invitation.workspace_id and w.type='business' and w.status='active') then
    raise exception 'The invited workspace is no longer active' using errcode='22023';
  end if;
  if exists(select 1 from public.workspace_members wm where wm.workspace_id=invitation.workspace_id and wm.user_id=actor_id) then
    raise exception 'You are already a member of this workspace' using errcode='23505';
  end if;

  insert into public.workspace_members(workspace_id,user_id,role,status,permission_overrides,joined_at)
  values(invitation.workspace_id,actor_id,invitation.role,'active','{}'::jsonb,now());

  for assignment in select e.value from jsonb_array_elements(invitation.activity_assignments) e(value) loop
    activity_id:=(assignment->>'activityId')::uuid;
    activity_role:=assignment->>'role';
    if not exists(select 1 from public.business_activities a
      where a.id=activity_id and a.workspace_id=invitation.workspace_id and a.status='active') then
      raise exception 'An invited activity is no longer available' using errcode='22023';
    end if;
    insert into public.activity_members(
      activity_id,workspace_id,user_id,role,status,permission_overrides
    ) values(
      activity_id,invitation.workspace_id,actor_id,activity_role,'active','{}'::jsonb
    );
    activity_ids:=activity_ids||jsonb_build_array(activity_id);
  end loop;

  update public.business_workspace_invitations
  set status='accepted',accepted_by=actor_id,accepted_at=now(),updated_at=now()
  where id=invitation.id;

  insert into public.permission_audit_logs(
    workspace_id,activity_id,actor_user_id,target_user_id,action,old_overrides,new_overrides
  ) values(
    invitation.workspace_id,null,actor_id,actor_id,'workspace_member.invitation_accepted',
    '{}'::jsonb,jsonb_build_object('role',invitation.role,'activity_ids',activity_ids)
  );

  return jsonb_build_object(
    'workspace_id',invitation.workspace_id,'role',invitation.role,
    'activity_ids',activity_ids
  );
end;
$$;

create or replace function public.revoke_business_workspace_invitation(
  target_workspace_id uuid,
  target_invitation_id uuid
) returns jsonb
language plpgsql security definer
set search_path to ''
as $$
declare
  actor_id uuid := (select auth.uid());
  invitation public.business_workspace_invitations%rowtype;
begin
  if actor_id is null then raise exception 'Authentication required' using errcode='42501'; end if;
  if not app_private.has_permission('collaborators.invite',target_workspace_id,null) then
    raise exception 'Collaborator invitation permission required' using errcode='42501';
  end if;
  select * into invitation from public.business_workspace_invitations
  where id=target_invitation_id and workspace_id=target_workspace_id for update;
  if not found then raise exception 'Invitation not found' using errcode='P0002'; end if;
  if invitation.status<>'pending' then raise exception 'Only pending invitations can be revoked' using errcode='22023'; end if;
  if invitation.role='admin' and not exists(
    select 1 from public.workspace_members wm
    where wm.workspace_id=target_workspace_id and wm.user_id=actor_id
      and wm.role='owner' and wm.status='active'
  ) then
    raise exception 'Only the workspace owner can revoke an administrator invitation' using errcode='42501';
  end if;
  update public.business_workspace_invitations
  set status='revoked',revoked_by=actor_id,revoked_at=now(),updated_at=now()
  where id=invitation.id;
  return jsonb_build_object('invitation_id',invitation.id,'status','revoked');
end;
$$;

create or replace function public.set_business_workspace_member_status(
  target_workspace_id uuid,
  target_user_id uuid,
  target_status text
) returns jsonb
language plpgsql security definer
set search_path to ''
as $$
declare
  actor_id uuid := (select auth.uid());
  actor_role text;
  target_role text;
  old_status text;
begin
  if actor_id is null then raise exception 'Authentication required' using errcode='42501'; end if;
  if target_status is null or target_status not in ('active','suspended') then raise exception 'Invalid member status' using errcode='22023'; end if;
  select wm.role into actor_role from public.workspace_members wm
  where wm.workspace_id=target_workspace_id and wm.user_id=actor_id and wm.status='active';
  if not found or not app_private.has_permission('collaborators.suspend',target_workspace_id,null) then
    raise exception 'Collaborator suspension permission required' using errcode='42501';
  end if;
  if target_user_id=actor_id then raise exception 'You cannot suspend or reactivate your own membership' using errcode='42501'; end if;
  select wm.role,wm.status into target_role,old_status from public.workspace_members wm
  where wm.workspace_id=target_workspace_id and wm.user_id=target_user_id for update;
  if not found then raise exception 'Target workspace member not found' using errcode='P0002'; end if;
  if target_role='owner' or (target_role='admin' and actor_role<>'owner') then
    raise exception 'This workspace member cannot be changed by your role' using errcode='42501';
  end if;
  update public.workspace_members set status=target_status,updated_at=now()
  where workspace_id=target_workspace_id and user_id=target_user_id;
  insert into public.permission_audit_logs(
    workspace_id,activity_id,actor_user_id,target_user_id,action,old_overrides,new_overrides
  ) values(
    target_workspace_id,null,actor_id,target_user_id,'workspace_member.status_updated',
    jsonb_build_object('status',old_status),jsonb_build_object('status',target_status)
  );
  return jsonb_build_object('user_id',target_user_id,'status',target_status);
end;
$$;

create or replace function public.set_business_workspace_member_role(
  target_workspace_id uuid,
  target_user_id uuid,
  target_role text
) returns jsonb
language plpgsql security definer
set search_path to ''
as $$
declare
  actor_id uuid := (select auth.uid());
  actor_role text;
  old_role text;
begin
  if actor_id is null then raise exception 'Authentication required' using errcode='42501'; end if;
  if target_role is null or target_role not in ('admin','accountant','member') then raise exception 'Invalid workspace role' using errcode='22023'; end if;
  select wm.role into actor_role from public.workspace_members wm
  where wm.workspace_id=target_workspace_id and wm.user_id=actor_id and wm.status='active';
  if not found or not app_private.has_permission('collaborators.permissions.manage',target_workspace_id,null) then
    raise exception 'Collaborator permission management required' using errcode='42501';
  end if;
  if target_user_id=actor_id then raise exception 'You cannot change your own workspace role' using errcode='42501'; end if;
  select wm.role into old_role from public.workspace_members wm
  where wm.workspace_id=target_workspace_id and wm.user_id=target_user_id for update;
  if not found then raise exception 'Target workspace member not found' using errcode='P0002'; end if;
  if old_role='owner' or (old_role='admin' and actor_role<>'owner') then
    raise exception 'This workspace role cannot be changed by your role' using errcode='42501';
  end if;
  if target_role='admin' and actor_role<>'owner' then
    raise exception 'Only the workspace owner can promote a member to administrator' using errcode='42501';
  end if;
  if target_role<>'admin' and not exists(
    select 1 from public.activity_members am
    where am.workspace_id=target_workspace_id and am.user_id=target_user_id and am.status='active'
  ) then
    raise exception 'Assign at least one activity before removing workspace administrator access' using errcode='22023';
  end if;
  update public.workspace_members set role=target_role,updated_at=now()
  where workspace_id=target_workspace_id and user_id=target_user_id;
  insert into public.permission_audit_logs(
    workspace_id,activity_id,actor_user_id,target_user_id,action,old_overrides,new_overrides
  ) values(
    target_workspace_id,null,actor_id,target_user_id,'workspace_member.role_updated',
    jsonb_build_object('role',old_role),jsonb_build_object('role',target_role)
  );
  return jsonb_build_object('user_id',target_user_id,'role',target_role);
end;
$$;

create or replace function public.set_business_activity_member_role(
  target_workspace_id uuid,
  target_user_id uuid,
  target_activity_id uuid,
  target_role text
) returns jsonb
language plpgsql security definer
set search_path to ''
as $$
declare
  actor_id uuid := (select auth.uid());
  actor_role text;
  member_role text;
  old_role text;
begin
  if actor_id is null then raise exception 'Authentication required' using errcode='42501'; end if;
  if target_role is not null and target_role not in ('manager','accountant','member') then
    raise exception 'Invalid activity role' using errcode='22023';
  end if;
  select wm.role into actor_role from public.workspace_members wm
  where wm.workspace_id=target_workspace_id and wm.user_id=actor_id and wm.status='active';
  if not found or not app_private.has_permission('collaborators.permissions.manage',target_workspace_id,target_activity_id) then
    raise exception 'Collaborator permission management required' using errcode='42501';
  end if;
  if target_user_id=actor_id then raise exception 'You cannot change your own activity assignment' using errcode='42501'; end if;
  if not exists(select 1 from public.business_activities a
    where a.id=target_activity_id and a.workspace_id=target_workspace_id and a.status='active') then
    raise exception 'Activity not found in this workspace' using errcode='P0002';
  end if;
  select wm.role into member_role from public.workspace_members wm
  where wm.workspace_id=target_workspace_id and wm.user_id=target_user_id and wm.status='active'
  for update;
  if not found then raise exception 'Target active workspace member not found' using errcode='P0002'; end if;
  if member_role='owner' then raise exception 'Owner activity access cannot be changed' using errcode='42501'; end if;
  if member_role='admin' and actor_role<>'owner' then
    raise exception 'Only the workspace owner can modify an administrator activity assignment' using errcode='42501';
  end if;
  select am.role into old_role from public.activity_members am
  where am.workspace_id=target_workspace_id and am.activity_id=target_activity_id and am.user_id=target_user_id
  for update;
  if target_role is null then
    if not found then raise exception 'Activity assignment not found' using errcode='P0002'; end if;
    delete from public.activity_members where workspace_id=target_workspace_id
      and activity_id=target_activity_id and user_id=target_user_id;
  else
    insert into public.activity_members(
      activity_id,workspace_id,user_id,role,status,permission_overrides
    ) values(target_activity_id,target_workspace_id,target_user_id,target_role,'active','{}'::jsonb)
    on conflict(activity_id,user_id) do update set role=excluded.role,status='active',updated_at=now();
  end if;
  insert into public.permission_audit_logs(
    workspace_id,activity_id,actor_user_id,target_user_id,action,old_overrides,new_overrides
  ) values(
    target_workspace_id,target_activity_id,actor_id,target_user_id,'activity_member.role_updated',
    jsonb_build_object('role',old_role),case when target_role is null then '{}'::jsonb else jsonb_build_object('role',target_role) end
  );
  return jsonb_build_object('user_id',target_user_id,'activity_id',target_activity_id,'role',target_role);
end;
$$;

-- Keep permission overrides aligned with the live authorization contract and protect administrators.
create or replace function app_private.set_member_permission_overrides(
  target_workspace_id uuid,
  target_user_id uuid,
  target_overrides jsonb,
  target_activity_id uuid default null
) returns void
language plpgsql
security definer
set search_path to ''
as $team_permission_overrides$
declare
  actor_id uuid := (select auth.uid());
  actor_workspace_role text;
  target_workspace_role text;
  target_activity_role text;
  old_value jsonb;
  permission_key text;
  permission_value jsonb;
  allowed_keys constant text[] := array[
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
  if target_workspace_id is null or target_user_id is null then
    raise exception 'Workspace and target user are required' using errcode='22023';
  end if;
  if target_user_id=actor_id then
    raise exception 'You cannot modify your own permission overrides' using errcode='42501';
  end if;
  if target_overrides is null or jsonb_typeof(target_overrides)<>'object' then
    raise exception 'Permission overrides must be a JSON object' using errcode='22023';
  end if;

  select wm.role into actor_workspace_role
  from public.workspace_members wm
  join public.workspaces w on w.id=wm.workspace_id
  where wm.workspace_id=target_workspace_id and wm.user_id=actor_id
    and wm.status='active' and w.status='active';
  if not found then raise exception 'Active workspace membership required' using errcode='42501'; end if;
  if not app_private.has_permission('collaborators.permissions.manage',target_workspace_id,target_activity_id) then
    raise exception 'You are not allowed to manage permissions at this scope' using errcode='42501';
  end if;

  for permission_key,permission_value in
    select e.key,e.value from jsonb_each(target_overrides) e
  loop
    if not(permission_key=any(allowed_keys)) then
      raise exception 'Unknown or protected permission key: %',permission_key using errcode='22023';
    end if;
    if jsonb_typeof(permission_value)<>'boolean' then
      raise exception 'Permission values must be boolean: %',permission_key using errcode='22023';
    end if;
    if (permission_value#>>'{}')::boolean
      and not app_private.has_permission(permission_key,target_workspace_id,target_activity_id) then
      raise exception 'You cannot grant a permission you do not possess: %',permission_key using errcode='42501';
    end if;
  end loop;

  if target_activity_id is null then
    if actor_workspace_role not in ('owner','admin') then
      raise exception 'Only workspace owners or admins can manage workspace-level overrides' using errcode='42501';
    end if;
    select wm.role,wm.permission_overrides into target_workspace_role,old_value
    from public.workspace_members wm
    where wm.workspace_id=target_workspace_id and wm.user_id=target_user_id
    for update;
    if not found then raise exception 'Target workspace membership not found' using errcode='P0002'; end if;
    if target_workspace_role='owner' then
      raise exception 'Owner permissions cannot be modified through overrides' using errcode='42501';
    end if;
    if target_workspace_role='admin' and actor_workspace_role<>'owner' then
      raise exception 'Only the workspace owner can modify administrator permissions' using errcode='42501';
    end if;
    update public.workspace_members set permission_overrides=target_overrides,updated_at=now()
    where workspace_id=target_workspace_id and user_id=target_user_id;
  else
    if not exists(
      select 1 from public.business_activities ba
      where ba.id=target_activity_id and ba.workspace_id=target_workspace_id and ba.status='active'
    ) then raise exception 'Active activity not found in this workspace' using errcode='P0002'; end if;

    select wm.role into target_workspace_role
    from public.workspace_members wm
    where wm.workspace_id=target_workspace_id and wm.user_id=target_user_id;
    if not found then raise exception 'Target workspace membership not found' using errcode='P0002'; end if;
    if target_workspace_role='owner' then
      raise exception 'Owner permissions cannot be modified through overrides' using errcode='42501';
    end if;
    if target_workspace_role='admin' and actor_workspace_role<>'owner' then
      raise exception 'Only the workspace owner can modify administrator permissions' using errcode='42501';
    end if;

    select am.role,am.permission_overrides into target_activity_role,old_value
    from public.activity_members am
    where am.activity_id=target_activity_id and am.workspace_id=target_workspace_id
      and am.user_id=target_user_id
    for update;
    if not found then raise exception 'Target activity membership not found' using errcode='P0002'; end if;
    if actor_workspace_role not in ('owner','admin') and target_activity_role<>'member' then
      raise exception 'Activity managers may only customize permissions for members' using errcode='42501';
    end if;
    update public.activity_members set permission_overrides=target_overrides,updated_at=now()
    where activity_id=target_activity_id and workspace_id=target_workspace_id and user_id=target_user_id;
  end if;

  insert into public.permission_audit_logs(
    workspace_id,activity_id,actor_user_id,target_user_id,action,old_overrides,new_overrides
  ) values(
    target_workspace_id,target_activity_id,actor_id,target_user_id,'permission_overrides.updated',
    coalesce(old_value,'{}'::jsonb),target_overrides
  );
end;
$team_permission_overrides$;

revoke all on function public.list_business_workspace_team(uuid) from public,anon,authenticated;
revoke all on function public.create_business_workspace_invitation(uuid,text,text,jsonb,text,timestamptz) from public,anon,authenticated;
revoke all on function public.accept_business_workspace_invitation(text) from public,anon,authenticated;
revoke all on function public.revoke_business_workspace_invitation(uuid,uuid) from public,anon,authenticated;
revoke all on function public.set_business_workspace_member_status(uuid,uuid,text) from public,anon,authenticated;
revoke all on function public.set_business_workspace_member_role(uuid,uuid,text) from public,anon,authenticated;
revoke all on function public.set_business_activity_member_role(uuid,uuid,uuid,text) from public,anon,authenticated;

grant execute on function public.list_business_workspace_team(uuid) to authenticated;
grant execute on function public.create_business_workspace_invitation(uuid,text,text,jsonb,text,timestamptz) to authenticated;
grant execute on function public.accept_business_workspace_invitation(text) to authenticated;
grant execute on function public.revoke_business_workspace_invitation(uuid,uuid) to authenticated;
grant execute on function public.set_business_workspace_member_status(uuid,uuid,text) to authenticated;
grant execute on function public.set_business_workspace_member_role(uuid,uuid,text) to authenticated;
grant execute on function public.set_business_activity_member_role(uuid,uuid,uuid,text) to authenticated;
