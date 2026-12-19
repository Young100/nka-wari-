
begin;

create index business_activities_workspace_type_idx
  on public.business_activities(workspace_id, workspace_type);

create index business_activities_created_by_idx
  on public.business_activities(created_by);

create index activity_members_activity_workspace_idx
  on public.activity_members(activity_id, workspace_id);

create index activity_members_workspace_user_idx
  on public.activity_members(workspace_id, user_id);

commit;
