
begin;

create table public.user_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text,
  avatar_path text,
  locale text not null default 'fr',
  timezone text not null default 'Africa/Ouagadougou',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint user_profiles_locale_length check (char_length(locale) between 2 and 10),
  constraint user_profiles_display_name_length check (
    display_name is null or char_length(display_name) between 1 and 120
  )
);

create table public.workspaces (
  id uuid primary key default gen_random_uuid(),
  type text not null,
  owner_user_id uuid not null references auth.users(id) on delete restrict,
  name text not null,
  status text not null default 'active',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint workspaces_type_check check (type in ('personal', 'business')),
  constraint workspaces_status_check check (status in ('active', 'suspended', 'archived')),
  constraint workspaces_name_length check (char_length(btrim(name)) between 1 and 120),
  constraint workspaces_id_type_unique unique (id, type)
);

create unique index workspaces_one_personal_per_owner
  on public.workspaces(owner_user_id)
  where type = 'personal';

create index workspaces_owner_user_id_idx
  on public.workspaces(owner_user_id);

create table public.workspace_members (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null,
  status text not null default 'active',
  permission_overrides jsonb not null default '{}'::jsonb,
  joined_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (workspace_id, user_id),
  constraint workspace_members_role_check check (role in ('owner', 'admin', 'accountant', 'member')),
  constraint workspace_members_status_check check (status in ('active', 'suspended')),
  constraint workspace_members_overrides_object check (jsonb_typeof(permission_overrides) = 'object')
);

create index workspace_members_user_id_idx
  on public.workspace_members(user_id, status);

create table public.business_activities (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null,
  workspace_type text not null default 'business',
  name text not null,
  description text,
  status text not null default 'active',
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint business_activities_workspace_type_check check (workspace_type = 'business'),
  constraint business_activities_status_check check (status in ('active', 'suspended', 'archived')),
  constraint business_activities_name_length check (char_length(btrim(name)) between 1 and 120),
  constraint business_activities_workspace_fk
    foreign key (workspace_id, workspace_type)
    references public.workspaces(id, type) on delete cascade,
  constraint business_activities_id_workspace_unique unique (id, workspace_id)
);

create index business_activities_workspace_id_idx
  on public.business_activities(workspace_id, status);

create table public.activity_members (
  activity_id uuid not null,
  workspace_id uuid not null,
  user_id uuid not null,
  role text not null default 'member',
  status text not null default 'active',
  permission_overrides jsonb not null default '{}'::jsonb,
  added_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (activity_id, user_id),
  constraint activity_members_role_check check (role in ('manager', 'accountant', 'member')),
  constraint activity_members_status_check check (status in ('active', 'suspended')),
  constraint activity_members_overrides_object check (jsonb_typeof(permission_overrides) = 'object'),
  constraint activity_members_activity_fk
    foreign key (activity_id, workspace_id)
    references public.business_activities(id, workspace_id) on delete cascade,
  constraint activity_members_workspace_member_fk
    foreign key (workspace_id, user_id)
    references public.workspace_members(workspace_id, user_id) on delete cascade
);

create index activity_members_user_id_idx
  on public.activity_members(user_id, status);

create or replace function app_private.is_workspace_member(target_workspace_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.workspace_members wm
    where wm.workspace_id = target_workspace_id
      and wm.user_id = (select auth.uid())
      and wm.status = 'active'
  );
$$;

create or replace function app_private.is_workspace_manager(target_workspace_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.workspace_members wm
    where wm.workspace_id = target_workspace_id
      and wm.user_id = (select auth.uid())
      and wm.status = 'active'
      and wm.role in ('owner', 'admin')
  );
$$;

create or replace function app_private.has_activity_access(target_activity_id uuid, target_workspace_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select
    app_private.is_workspace_manager(target_workspace_id)
    or exists (
      select 1
      from public.activity_members am
      where am.activity_id = target_activity_id
        and am.workspace_id = target_workspace_id
        and am.user_id = (select auth.uid())
        and am.status = 'active'
    );
$$;

create or replace function app_private.add_workspace_owner_membership()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.workspace_members (workspace_id, user_id, role, status)
  values (new.id, new.owner_user_id, 'owner', 'active');
  return new;
end;
$$;

create trigger workspaces_add_owner_membership
after insert on public.workspaces
for each row execute function app_private.add_workspace_owner_membership();

create or replace function app_private.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger user_profiles_set_updated_at
before update on public.user_profiles
for each row execute function app_private.set_updated_at();

create trigger workspaces_set_updated_at
before update on public.workspaces
for each row execute function app_private.set_updated_at();

create trigger workspace_members_set_updated_at
before update on public.workspace_members
for each row execute function app_private.set_updated_at();

create trigger business_activities_set_updated_at
before update on public.business_activities
for each row execute function app_private.set_updated_at();

create trigger activity_members_set_updated_at
before update on public.activity_members
for each row execute function app_private.set_updated_at();

alter table public.user_profiles enable row level security;
alter table public.workspaces enable row level security;
alter table public.workspace_members enable row level security;
alter table public.business_activities enable row level security;
alter table public.activity_members enable row level security;

create policy "profile_select_own"
on public.user_profiles for select to authenticated
using (id = (select auth.uid()));

create policy "profile_insert_own"
on public.user_profiles for insert to authenticated
with check (id = (select auth.uid()));

create policy "profile_update_own"
on public.user_profiles for update to authenticated
using (id = (select auth.uid()))
with check (id = (select auth.uid()));

create policy "workspace_select_member"
on public.workspaces for select to authenticated
using (app_private.is_workspace_member(id));

create policy "workspace_insert_as_owner"
on public.workspaces for insert to authenticated
with check (owner_user_id = (select auth.uid()));

create policy "workspace_update_managers"
on public.workspaces for update to authenticated
using (app_private.is_workspace_manager(id))
with check (app_private.is_workspace_manager(id));

create policy "workspace_members_select_member"
on public.workspace_members for select to authenticated
using (app_private.is_workspace_member(workspace_id));

create policy "business_activities_select_authorized"
on public.business_activities for select to authenticated
using (app_private.has_activity_access(id, workspace_id));

create policy "business_activities_insert_managers"
on public.business_activities for insert to authenticated
with check (app_private.is_workspace_manager(workspace_id)
  and created_by = (select auth.uid()));

create policy "business_activities_update_managers"
on public.business_activities for update to authenticated
using (app_private.is_workspace_manager(workspace_id))
with check (app_private.is_workspace_manager(workspace_id));

create policy "activity_members_select_authorized"
on public.activity_members for select to authenticated
using (app_private.has_activity_access(activity_id, workspace_id));

revoke all on public.user_profiles, public.workspaces, public.workspace_members,
  public.business_activities, public.activity_members from anon;

grant select, insert, update on public.user_profiles to authenticated;
grant select, insert, update on public.workspaces to authenticated;
grant select on public.workspace_members to authenticated;
grant select, insert, update on public.business_activities to authenticated;
grant select on public.activity_members to authenticated;

revoke all on schema app_private from public, anon;
grant usage on schema app_private to authenticated;

revoke all on function app_private.is_workspace_member(uuid) from public, anon, authenticated;
revoke all on function app_private.is_workspace_manager(uuid) from public, anon, authenticated;
revoke all on function app_private.has_activity_access(uuid, uuid) from public, anon, authenticated;
revoke all on function app_private.add_workspace_owner_membership() from public, anon, authenticated;
revoke all on function app_private.set_updated_at() from public, anon, authenticated;

grant execute on function app_private.is_workspace_member(uuid) to authenticated;
grant execute on function app_private.is_workspace_manager(uuid) to authenticated;
grant execute on function app_private.has_activity_access(uuid, uuid) to authenticated;

comment on table public.user_profiles is 'Profil applicatif associé à un compte Supabase Auth.';
comment on table public.workspaces is 'Espaces personnels ou professionnels de Nka Wari.';
comment on table public.workspace_members is 'Membres et rôles au niveau de chaque espace.';
comment on table public.business_activities is 'Activités strictement rattachées à un espace professionnel.';
comment on table public.activity_members is 'Accès des membres aux activités professionnelles, avec permissions personnalisables.';

commit;
