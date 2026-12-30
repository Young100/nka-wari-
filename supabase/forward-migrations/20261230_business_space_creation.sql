-- Nka Wari — forward-only candidate migration.
-- Adds the production business-space creation contract without changing the hosted project.
-- Apply only after review and an isolated PostgreSQL 17 test.

begin;

alter table public.workspaces
  add column if not exists legal_form text,
  add column if not exists ifu_number text,
  add column if not exists rccm_number text;

alter table public.business_activities
  add column if not exists code text,
  add column if not exists sector text;

create table if not exists public.business_space_creation_requests (
  user_id uuid not null references auth.users(id) on delete cascade,
  request_id uuid not null,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, request_id),
  unique (workspace_id)
);

alter table public.business_space_creation_requests enable row level security;
revoke all on public.business_space_creation_requests from public, anon, authenticated;

create or replace function public.create_business_workspace(
  p_request_id uuid,
  p_name text,
  p_legal_form text,
  p_ifu_number text default null,
  p_rccm_number text default null,
  p_activity_name text default 'Activité principale',
  p_sector text default 'Commerce & distribution'
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := (select auth.uid());
  v_workspace_id uuid;
  v_activity_id uuid;
  v_name text := btrim(coalesce(p_name, ''));
  v_legal_form text := btrim(coalesce(p_legal_form, 'Entreprise Individuelle'));
  v_activity_name text := btrim(coalesce(p_activity_name, 'Activité principale'));
  v_sector text := btrim(coalesce(p_sector, 'Commerce & distribution'));
  v_ifu text := nullif(btrim(coalesce(p_ifu_number, '')), '');
  v_rccm text := nullif(btrim(coalesce(p_rccm_number, '')), '');
  v_existing_workspace uuid;
  v_result jsonb;
begin
  if v_actor is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if p_request_id is null then
    raise exception 'Request id is required' using errcode = '22023';
  end if;
  if char_length(v_name) not between 1 and 120
     or char_length(v_legal_form) not between 1 and 80
     or char_length(v_activity_name) not between 1 and 120
     or char_length(v_sector) not between 1 and 120
     or (v_ifu is not null and char_length(v_ifu) > 60)
     or (v_rccm is not null and char_length(v_rccm) > 60) then
    raise exception 'Invalid business workspace fields' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_actor::text || ':' || p_request_id::text, 0)
  );

  select r.workspace_id into v_existing_workspace
  from public.business_space_creation_requests r
  where r.user_id = v_actor and r.request_id = p_request_id;

  if found then
    select jsonb_build_object(
      'id', w.id, 'name', w.name, 'legalForm', w.legal_form,
      'ifuNumber', w.ifu_number, 'rccmNumber', w.rccm_number,
      'primaryCurrency', 'XOF', 'countryCode', 'BF',
      'activities', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', a.id, 'businessSpaceId', a.workspace_id, 'code', a.code,
          'name', a.name, 'sector', a.sector, 'isActive', a.status = 'active'
        ) order by a.created_at)
        from public.business_activities a where a.workspace_id = w.id
      ), '[]'::jsonb)
    ) into v_result
    from public.workspaces w where w.id = v_existing_workspace;
    return v_result;
  end if;

  insert into public.workspaces(type, owner_user_id, name, legal_form, ifu_number, rccm_number)
  values ('business', v_actor, v_name, v_legal_form, v_ifu, v_rccm)
  returning id into v_workspace_id;

  -- The existing workspaces_add_owner_membership trigger creates the owner membership.
  insert into public.business_activities(
    workspace_id, workspace_type, code, name, description, sector, status, created_by
  ) values (
    v_workspace_id, 'business', 'ACT-01', v_activity_name, v_sector, v_sector, 'active', v_actor
  ) returning id into v_activity_id;

  insert into public.financial_accounts(
    workspace_id, workspace_type, activity_id, name, account_type, currency, created_by
  ) values (
    v_workspace_id, 'business', v_activity_id, 'Caisse ' || v_activity_name, 'cash', 'XOF', v_actor
  );

  insert into public.business_space_creation_requests(user_id, request_id, workspace_id)
  values (v_actor, p_request_id, v_workspace_id);

  select jsonb_build_object(
    'id', w.id, 'name', w.name, 'legalForm', w.legal_form,
    'ifuNumber', w.ifu_number, 'rccmNumber', w.rccm_number,
    'primaryCurrency', 'XOF', 'countryCode', 'BF',
    'activities', jsonb_build_array(jsonb_build_object(
      'id', a.id, 'businessSpaceId', a.workspace_id, 'code', a.code,
      'name', a.name, 'sector', a.sector, 'isActive', true
    ))
  ) into v_result
  from public.workspaces w
  join public.business_activities a on a.id = v_activity_id
  where w.id = v_workspace_id;

  return v_result;
end;
$function$;

revoke all on function public.create_business_workspace(uuid,text,text,text,text,text,text) from public, anon, authenticated;
grant execute on function public.create_business_workspace(uuid,text,text,text,text,text,text) to authenticated;

commit;
