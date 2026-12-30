-- Nka Wari — independent business supplier directory.
-- Additive only: supplier liabilities remain derived from expenses and payments.
begin;

alter table public.business_suppliers
  add column if not exists category text,
  add column if not exists phone text,
  add column if not exists email text,
  add column if not exists city text,
  add column if not exists notes text,
  add column if not exists archived_at timestamptz;

alter table public.business_suppliers
  drop constraint if exists business_suppliers_category_length_check,
  add constraint business_suppliers_category_length_check
    check (category is null or char_length(btrim(category)) between 1 and 100),
  drop constraint if exists business_suppliers_phone_length_check,
  add constraint business_suppliers_phone_length_check
    check (phone is null or char_length(btrim(phone)) <= 40),
  drop constraint if exists business_suppliers_email_length_check,
  add constraint business_suppliers_email_length_check
    check (email is null or char_length(btrim(email)) <= 254),
  drop constraint if exists business_suppliers_email_format_check,
  add constraint business_suppliers_email_format_check
    check (email is null or email ~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+
  add constraint business_suppliers_city_length_check
    check (city is null or char_length(btrim(city)) <= 120),
  drop constraint if exists business_suppliers_notes_length_check,
  add constraint business_suppliers_notes_length_check
    check (notes is null or char_length(btrim(notes)) <= 2000);

create index if not exists business_suppliers_active_workspace_idx
  on public.business_suppliers(workspace_id, name)
  where archived_at is null;


-- A later expense entered by supplier name reactivates an archived canonical
-- supplier record. Historical expenses remain linked to the same supplier ID.
create or replace function app_private.reactivate_business_supplier_for_expense()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  update public.business_suppliers
  set archived_at = null, updated_at = now()
  where id = new.supplier_id and workspace_id = new.workspace_id and archived_at is not null;
  return new;
end;
$$;
revoke all on function app_private.reactivate_business_supplier_for_expense() from public, anon, authenticated;
drop trigger if exists business_expenses_reactivate_supplier on public.business_expenses;
create trigger business_expenses_reactivate_supplier
  before insert on public.business_expenses
  for each row execute function app_private.reactivate_business_supplier_for_expense();

create or replace function public.list_business_suppliers(target_workspace_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare actor_id uuid := (select auth.uid());
declare result jsonb;
begin
  if actor_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.workspaces w
    where w.id = target_workspace_id and w.type = 'business' and w.status = 'active'
  ) or not app_private.has_permission('transactions.read', target_workspace_id, null) then
    raise exception 'Business workspace is not accessible' using errcode = '42501';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', s.id,
    'workspace_id', s.workspace_id,
    'name', s.name,
    'category', s.category,
    'phone', s.phone,
    'email', s.email,
    'city', s.city,
    'notes', s.notes,
    'created_at', s.created_at,
    'updated_at', s.updated_at,
    'archived_at', s.archived_at,
    'balances', coalesce((
      select jsonb_agg(jsonb_build_object(
        'currency', totals.currency,
        'total_amount', totals.total_amount,
        'paid_amount', totals.paid_amount,
        'remaining_amount', greatest(0, totals.total_amount - totals.paid_amount)
      ) order by totals.currency)
      from (
        select e.currency,
          sum(e.amount)::numeric(20,4) as total_amount,
          sum(coalesce(p.paid_amount, 0))::numeric(20,4) as paid_amount
        from public.business_expenses e
        left join lateral (
          select sum(ep.amount)::numeric(20,4) as paid_amount
          from public.business_expense_payments ep
          where ep.expense_id = e.id and ep.currency = e.currency
        ) p on true
        where e.supplier_id = s.id and e.workspace_id = s.workspace_id
          and e.status <> 'cancelled'
        group by e.currency
      ) totals
    ), '[]'::jsonb)
  ) order by s.name), '[]'::jsonb)
  into result
  from public.business_suppliers s
  where s.workspace_id = target_workspace_id and s.archived_at is null;

  return result;
end;
$$;

create or replace function public.upsert_business_supplier(
  target_workspace_id uuid,
  target_supplier_id uuid default null,
  target_name text default null,
  target_category text default null,
  target_phone text default null,
  target_email text default null,
  target_city text default null,
  target_notes text default null
) returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare actor_id uuid := (select auth.uid());
declare supplier_row public.business_suppliers%rowtype;
declare clean_name text := btrim(coalesce(target_name, ''));
begin
  if actor_id is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if char_length(clean_name) not between 1 and 180
    or (target_category is not null and char_length(btrim(target_category)) > 100)
    or (target_phone is not null and char_length(btrim(target_phone)) > 40)
    or (target_email is not null and char_length(btrim(target_email)) > 254)
    or (target_email is not null and btrim(target_email) <> ''
      and btrim(target_email) !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+
    or (target_notes is not null and char_length(btrim(target_notes)) > 2000) then
    raise exception 'Invalid supplier fields' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.workspaces w
    where w.id = target_workspace_id and w.type = 'business' and w.status = 'active'
  ) or not app_private.has_permission('transactions.create', target_workspace_id, null) then
    raise exception 'Business workspace write permission required' using errcode = '42501';
  end if;

  if target_supplier_id is null then
    insert into public.business_suppliers(
      workspace_id, workspace_type, name, normalized_name, created_by,
      category, phone, email, city, notes
    ) values (
      target_workspace_id, 'business', clean_name, lower(clean_name), actor_id,
      nullif(btrim(coalesce(target_category, '')), ''),
      nullif(btrim(coalesce(target_phone, '')), ''),
      nullif(btrim(coalesce(target_email, '')), ''),
      nullif(btrim(coalesce(target_city, '')), ''),
      nullif(btrim(coalesce(target_notes, '')), '')
    )
    on conflict (workspace_id, normalized_name) do update
      set name = excluded.name, category = excluded.category, phone = excluded.phone,
        email = excluded.email, city = excluded.city, notes = excluded.notes,
        archived_at = null, updated_at = now()
    returning * into supplier_row;
  else
    update public.business_suppliers s
    set name = clean_name,
      normalized_name = lower(clean_name),
      category = nullif(btrim(coalesce(target_category, '')), ''),
      phone = nullif(btrim(coalesce(target_phone, '')), ''),
      email = nullif(btrim(coalesce(target_email, '')), ''),
      city = nullif(btrim(coalesce(target_city, '')), ''),
      notes = nullif(btrim(coalesce(target_notes, '')), ''),
      updated_at = now()
    where s.id = target_supplier_id
      and s.workspace_id = target_workspace_id
      and s.archived_at is null
    returning * into supplier_row;
    if not found then raise exception 'Supplier not found' using errcode = 'P0002'; end if;
  end if;

  return jsonb_build_object(
    'id', supplier_row.id, 'workspace_id', supplier_row.workspace_id,
    'name', supplier_row.name, 'category', supplier_row.category,
    'phone', supplier_row.phone, 'email', supplier_row.email,
    'city', supplier_row.city, 'notes', supplier_row.notes,
    'created_at', supplier_row.created_at, 'updated_at', supplier_row.updated_at
  );
end;
$$;

create or replace function public.archive_business_supplier(
  target_workspace_id uuid,
  target_supplier_id uuid
) returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare actor_id uuid := (select auth.uid());
declare archived_id uuid;
begin
  if actor_id is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if not exists (
    select 1 from public.workspaces w
    where w.id = target_workspace_id and w.type = 'business' and w.status = 'active'
  ) or not app_private.has_permission('transactions.create', target_workspace_id, null) then
    raise exception 'Business workspace write permission required' using errcode = '42501';
  end if;
  update public.business_suppliers s
  set archived_at = coalesce(s.archived_at, now()), updated_at = now()
  where s.id = target_supplier_id and s.workspace_id = target_workspace_id
  returning s.id into archived_id;
  if archived_id is null then raise exception 'Supplier not found' using errcode = 'P0002'; end if;
  return jsonb_build_object('id', archived_id, 'archived', true);
end;
$$;

revoke all on function public.list_business_suppliers(uuid) from public, anon;
revoke all on function public.upsert_business_supplier(uuid,uuid,text,text,text,text,text,text) from public, anon;
revoke all on function public.archive_business_supplier(uuid,uuid) from public, anon;
grant execute on function public.list_business_suppliers(uuid) to authenticated;
grant execute on function public.upsert_business_supplier(uuid,uuid,text,text,text,text,text,text) to authenticated;
grant execute on function public.archive_business_supplier(uuid,uuid) to authenticated;

commit;
),
  drop constraint if exists business_suppliers_city_length_check,
  add constraint business_suppliers_city_length_check
    check (city is null or char_length(btrim(city)) <= 120),
  drop constraint if exists business_suppliers_notes_length_check,
  add constraint business_suppliers_notes_length_check
    check (notes is null or char_length(btrim(notes)) <= 2000);

create index if not exists business_suppliers_active_workspace_idx
  on public.business_suppliers(workspace_id, name)
  where archived_at is null;


-- A later expense entered by supplier name reactivates an archived canonical
-- supplier record. Historical expenses remain linked to the same supplier ID.
create or replace function app_private.reactivate_business_supplier_for_expense()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  update public.business_suppliers
  set archived_at = null, updated_at = now()
  where id = new.supplier_id and workspace_id = new.workspace_id and archived_at is not null;
  return new;
end;
$$;
revoke all on function app_private.reactivate_business_supplier_for_expense() from public, anon, authenticated;
drop trigger if exists business_expenses_reactivate_supplier on public.business_expenses;
create trigger business_expenses_reactivate_supplier
  before insert on public.business_expenses
  for each row execute function app_private.reactivate_business_supplier_for_expense();

create or replace function public.list_business_suppliers(target_workspace_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare actor_id uuid := (select auth.uid());
declare result jsonb;
begin
  if actor_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.workspaces w
    where w.id = target_workspace_id and w.type = 'business' and w.status = 'active'
  ) or not app_private.has_permission('transactions.read', target_workspace_id, null) then
    raise exception 'Business workspace is not accessible' using errcode = '42501';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', s.id,
    'workspace_id', s.workspace_id,
    'name', s.name,
    'category', s.category,
    'phone', s.phone,
    'email', s.email,
    'city', s.city,
    'notes', s.notes,
    'created_at', s.created_at,
    'updated_at', s.updated_at,
    'archived_at', s.archived_at,
    'balances', coalesce((
      select jsonb_agg(jsonb_build_object(
        'currency', totals.currency,
        'total_amount', totals.total_amount,
        'paid_amount', totals.paid_amount,
        'remaining_amount', greatest(0, totals.total_amount - totals.paid_amount)
      ) order by totals.currency)
      from (
        select e.currency,
          sum(e.amount)::numeric(20,4) as total_amount,
          sum(coalesce(p.paid_amount, 0))::numeric(20,4) as paid_amount
        from public.business_expenses e
        left join lateral (
          select sum(ep.amount)::numeric(20,4) as paid_amount
          from public.business_expense_payments ep
          where ep.expense_id = e.id and ep.currency = e.currency
        ) p on true
        where e.supplier_id = s.id and e.workspace_id = s.workspace_id
          and e.status <> 'cancelled'
        group by e.currency
      ) totals
    ), '[]'::jsonb)
  ) order by s.name), '[]'::jsonb)
  into result
  from public.business_suppliers s
  where s.workspace_id = target_workspace_id and s.archived_at is null;

  return result;
end;
$$;

create or replace function public.upsert_business_supplier(
  target_workspace_id uuid,
  target_supplier_id uuid default null,
  target_name text default null,
  target_category text default null,
  target_phone text default null,
  target_email text default null,
  target_city text default null,
  target_notes text default null
) returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare actor_id uuid := (select auth.uid());
declare supplier_row public.business_suppliers%rowtype;
declare clean_name text := btrim(coalesce(target_name, ''));
begin
  if actor_id is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if char_length(clean_name) not between 1 and 180
    or (target_category is not null and char_length(btrim(target_category)) > 100)
    or (target_phone is not null and char_length(btrim(target_phone)) > 40)
    or (target_email is not null and char_length(btrim(target_email)) > 254)
    or (target_city is not null and char_length(btrim(target_city)) > 120)
    or (target_notes is not null and char_length(btrim(target_notes)) > 2000) then
    raise exception 'Invalid supplier fields' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.workspaces w
    where w.id = target_workspace_id and w.type = 'business' and w.status = 'active'
  ) or not app_private.has_permission('transactions.create', target_workspace_id, null) then
    raise exception 'Business workspace write permission required' using errcode = '42501';
  end if;

  if target_supplier_id is null then
    insert into public.business_suppliers(
      workspace_id, workspace_type, name, normalized_name, created_by,
      category, phone, email, city, notes
    ) values (
      target_workspace_id, 'business', clean_name, lower(clean_name), actor_id,
      nullif(btrim(coalesce(target_category, '')), ''),
      nullif(btrim(coalesce(target_phone, '')), ''),
      nullif(btrim(coalesce(target_email, '')), ''),
      nullif(btrim(coalesce(target_city, '')), ''),
      nullif(btrim(coalesce(target_notes, '')), '')
    )
    on conflict (workspace_id, normalized_name) do update
      set name = excluded.name, category = excluded.category, phone = excluded.phone,
        email = excluded.email, city = excluded.city, notes = excluded.notes,
        archived_at = null, updated_at = now()
    returning * into supplier_row;
  else
    update public.business_suppliers s
    set name = clean_name,
      normalized_name = lower(clean_name),
      category = nullif(btrim(coalesce(target_category, '')), ''),
      phone = nullif(btrim(coalesce(target_phone, '')), ''),
      email = nullif(btrim(coalesce(target_email, '')), ''),
      city = nullif(btrim(coalesce(target_city, '')), ''),
      notes = nullif(btrim(coalesce(target_notes, '')), ''),
      updated_at = now()
    where s.id = target_supplier_id
      and s.workspace_id = target_workspace_id
      and s.archived_at is null
    returning * into supplier_row;
    if not found then raise exception 'Supplier not found' using errcode = 'P0002'; end if;
  end if;

  return jsonb_build_object(
    'id', supplier_row.id, 'workspace_id', supplier_row.workspace_id,
    'name', supplier_row.name, 'category', supplier_row.category,
    'phone', supplier_row.phone, 'email', supplier_row.email,
    'city', supplier_row.city, 'notes', supplier_row.notes,
    'created_at', supplier_row.created_at, 'updated_at', supplier_row.updated_at
  );
end;
$$;

create or replace function public.archive_business_supplier(
  target_workspace_id uuid,
  target_supplier_id uuid
) returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare actor_id uuid := (select auth.uid());
declare archived_id uuid;
begin
  if actor_id is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if not exists (
    select 1 from public.workspaces w
    where w.id = target_workspace_id and w.type = 'business' and w.status = 'active'
  ) or not app_private.has_permission('transactions.create', target_workspace_id, null) then
    raise exception 'Business workspace write permission required' using errcode = '42501';
  end if;
  update public.business_suppliers s
  set archived_at = coalesce(s.archived_at, now()), updated_at = now()
  where s.id = target_supplier_id and s.workspace_id = target_workspace_id
  returning s.id into archived_id;
  if archived_id is null then raise exception 'Supplier not found' using errcode = 'P0002'; end if;
  return jsonb_build_object('id', archived_id, 'archived', true);
end;
$$;

revoke all on function public.list_business_suppliers(uuid) from public, anon;
revoke all on function public.upsert_business_supplier(uuid,uuid,text,text,text,text,text,text) from public, anon;
revoke all on function public.archive_business_supplier(uuid,uuid) from public, anon;
grant execute on function public.list_business_suppliers(uuid) to authenticated;
grant execute on function public.upsert_business_supplier(uuid,uuid,text,text,text,text,text,text) to authenticated;
grant execute on function public.archive_business_supplier(uuid,uuid) to authenticated;

commit;
)
    or (target_city is not null and char_length(btrim(target_city)) > 120)
    or (target_notes is not null and char_length(btrim(target_notes)) > 2000) then
    raise exception 'Invalid supplier fields' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.workspaces w
    where w.id = target_workspace_id and w.type = 'business' and w.status = 'active'
  ) or not app_private.has_permission('transactions.create', target_workspace_id, null) then
    raise exception 'Business workspace write permission required' using errcode = '42501';
  end if;

  if target_supplier_id is null then
    insert into public.business_suppliers(
      workspace_id, workspace_type, name, normalized_name, created_by,
      category, phone, email, city, notes
    ) values (
      target_workspace_id, 'business', clean_name, lower(clean_name), actor_id,
      nullif(btrim(coalesce(target_category, '')), ''),
      nullif(btrim(coalesce(target_phone, '')), ''),
      nullif(btrim(coalesce(target_email, '')), ''),
      nullif(btrim(coalesce(target_city, '')), ''),
      nullif(btrim(coalesce(target_notes, '')), '')
    )
    on conflict (workspace_id, normalized_name) do update
      set name = excluded.name, category = excluded.category, phone = excluded.phone,
        email = excluded.email, city = excluded.city, notes = excluded.notes,
        archived_at = null, updated_at = now()
    returning * into supplier_row;
  else
    update public.business_suppliers s
    set name = clean_name,
      normalized_name = lower(clean_name),
      category = nullif(btrim(coalesce(target_category, '')), ''),
      phone = nullif(btrim(coalesce(target_phone, '')), ''),
      email = nullif(btrim(coalesce(target_email, '')), ''),
      city = nullif(btrim(coalesce(target_city, '')), ''),
      notes = nullif(btrim(coalesce(target_notes, '')), ''),
      updated_at = now()
    where s.id = target_supplier_id
      and s.workspace_id = target_workspace_id
      and s.archived_at is null
    returning * into supplier_row;
    if not found then raise exception 'Supplier not found' using errcode = 'P0002'; end if;
  end if;

  return jsonb_build_object(
    'id', supplier_row.id, 'workspace_id', supplier_row.workspace_id,
    'name', supplier_row.name, 'category', supplier_row.category,
    'phone', supplier_row.phone, 'email', supplier_row.email,
    'city', supplier_row.city, 'notes', supplier_row.notes,
    'created_at', supplier_row.created_at, 'updated_at', supplier_row.updated_at
  );
end;
$$;

create or replace function public.archive_business_supplier(
  target_workspace_id uuid,
  target_supplier_id uuid
) returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare actor_id uuid := (select auth.uid());
declare archived_id uuid;
begin
  if actor_id is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if not exists (
    select 1 from public.workspaces w
    where w.id = target_workspace_id and w.type = 'business' and w.status = 'active'
  ) or not app_private.has_permission('transactions.create', target_workspace_id, null) then
    raise exception 'Business workspace write permission required' using errcode = '42501';
  end if;
  update public.business_suppliers s
  set archived_at = coalesce(s.archived_at, now()), updated_at = now()
  where s.id = target_supplier_id and s.workspace_id = target_workspace_id
  returning s.id into archived_id;
  if archived_id is null then raise exception 'Supplier not found' using errcode = 'P0002'; end if;
  return jsonb_build_object('id', archived_id, 'archived', true);
end;
$$;

revoke all on function public.list_business_suppliers(uuid) from public, anon;
revoke all on function public.upsert_business_supplier(uuid,uuid,text,text,text,text,text,text) from public, anon;
revoke all on function public.archive_business_supplier(uuid,uuid) from public, anon;
grant execute on function public.list_business_suppliers(uuid) to authenticated;
grant execute on function public.upsert_business_supplier(uuid,uuid,text,text,text,text,text,text) to authenticated;
grant execute on function public.archive_business_supplier(uuid,uuid) to authenticated;

commit;
),
  drop constraint if exists business_suppliers_city_length_check,
  add constraint business_suppliers_city_length_check
    check (city is null or char_length(btrim(city)) <= 120),
  drop constraint if exists business_suppliers_notes_length_check,
  add constraint business_suppliers_notes_length_check
    check (notes is null or char_length(btrim(notes)) <= 2000);

create index if not exists business_suppliers_active_workspace_idx
  on public.business_suppliers(workspace_id, name)
  where archived_at is null;


-- A later expense entered by supplier name reactivates an archived canonical
-- supplier record. Historical expenses remain linked to the same supplier ID.
create or replace function app_private.reactivate_business_supplier_for_expense()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
begin
  update public.business_suppliers
  set archived_at = null, updated_at = now()
  where id = new.supplier_id and workspace_id = new.workspace_id and archived_at is not null;
  return new;
end;
$$;
revoke all on function app_private.reactivate_business_supplier_for_expense() from public, anon, authenticated;
drop trigger if exists business_expenses_reactivate_supplier on public.business_expenses;
create trigger business_expenses_reactivate_supplier
  before insert on public.business_expenses
  for each row execute function app_private.reactivate_business_supplier_for_expense();

create or replace function public.list_business_suppliers(target_workspace_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare actor_id uuid := (select auth.uid());
declare result jsonb;
begin
  if actor_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.workspaces w
    where w.id = target_workspace_id and w.type = 'business' and w.status = 'active'
  ) or not app_private.has_permission('transactions.read', target_workspace_id, null) then
    raise exception 'Business workspace is not accessible' using errcode = '42501';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', s.id,
    'workspace_id', s.workspace_id,
    'name', s.name,
    'category', s.category,
    'phone', s.phone,
    'email', s.email,
    'city', s.city,
    'notes', s.notes,
    'created_at', s.created_at,
    'updated_at', s.updated_at,
    'archived_at', s.archived_at,
    'balances', coalesce((
      select jsonb_agg(jsonb_build_object(
        'currency', totals.currency,
        'total_amount', totals.total_amount,
        'paid_amount', totals.paid_amount,
        'remaining_amount', greatest(0, totals.total_amount - totals.paid_amount)
      ) order by totals.currency)
      from (
        select e.currency,
          sum(e.amount)::numeric(20,4) as total_amount,
          sum(coalesce(p.paid_amount, 0))::numeric(20,4) as paid_amount
        from public.business_expenses e
        left join lateral (
          select sum(ep.amount)::numeric(20,4) as paid_amount
          from public.business_expense_payments ep
          where ep.expense_id = e.id and ep.currency = e.currency
        ) p on true
        where e.supplier_id = s.id and e.workspace_id = s.workspace_id
          and e.status <> 'cancelled'
        group by e.currency
      ) totals
    ), '[]'::jsonb)
  ) order by s.name), '[]'::jsonb)
  into result
  from public.business_suppliers s
  where s.workspace_id = target_workspace_id and s.archived_at is null;

  return result;
end;
$$;

create or replace function public.upsert_business_supplier(
  target_workspace_id uuid,
  target_supplier_id uuid default null,
  target_name text default null,
  target_category text default null,
  target_phone text default null,
  target_email text default null,
  target_city text default null,
  target_notes text default null
) returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare actor_id uuid := (select auth.uid());
declare supplier_row public.business_suppliers%rowtype;
declare clean_name text := btrim(coalesce(target_name, ''));
begin
  if actor_id is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if char_length(clean_name) not between 1 and 180
    or (target_category is not null and char_length(btrim(target_category)) > 100)
    or (target_phone is not null and char_length(btrim(target_phone)) > 40)
    or (target_email is not null and char_length(btrim(target_email)) > 254)
    or (target_city is not null and char_length(btrim(target_city)) > 120)
    or (target_notes is not null and char_length(btrim(target_notes)) > 2000) then
    raise exception 'Invalid supplier fields' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.workspaces w
    where w.id = target_workspace_id and w.type = 'business' and w.status = 'active'
  ) or not app_private.has_permission('transactions.create', target_workspace_id, null) then
    raise exception 'Business workspace write permission required' using errcode = '42501';
  end if;

  if target_supplier_id is null then
    insert into public.business_suppliers(
      workspace_id, workspace_type, name, normalized_name, created_by,
      category, phone, email, city, notes
    ) values (
      target_workspace_id, 'business', clean_name, lower(clean_name), actor_id,
      nullif(btrim(coalesce(target_category, '')), ''),
      nullif(btrim(coalesce(target_phone, '')), ''),
      nullif(btrim(coalesce(target_email, '')), ''),
      nullif(btrim(coalesce(target_city, '')), ''),
      nullif(btrim(coalesce(target_notes, '')), '')
    )
    on conflict (workspace_id, normalized_name) do update
      set name = excluded.name, category = excluded.category, phone = excluded.phone,
        email = excluded.email, city = excluded.city, notes = excluded.notes,
        archived_at = null, updated_at = now()
    returning * into supplier_row;
  else
    update public.business_suppliers s
    set name = clean_name,
      normalized_name = lower(clean_name),
      category = nullif(btrim(coalesce(target_category, '')), ''),
      phone = nullif(btrim(coalesce(target_phone, '')), ''),
      email = nullif(btrim(coalesce(target_email, '')), ''),
      city = nullif(btrim(coalesce(target_city, '')), ''),
      notes = nullif(btrim(coalesce(target_notes, '')), ''),
      updated_at = now()
    where s.id = target_supplier_id
      and s.workspace_id = target_workspace_id
      and s.archived_at is null
    returning * into supplier_row;
    if not found then raise exception 'Supplier not found' using errcode = 'P0002'; end if;
  end if;

  return jsonb_build_object(
    'id', supplier_row.id, 'workspace_id', supplier_row.workspace_id,
    'name', supplier_row.name, 'category', supplier_row.category,
    'phone', supplier_row.phone, 'email', supplier_row.email,
    'city', supplier_row.city, 'notes', supplier_row.notes,
    'created_at', supplier_row.created_at, 'updated_at', supplier_row.updated_at
  );
end;
$$;

create or replace function public.archive_business_supplier(
  target_workspace_id uuid,
  target_supplier_id uuid
) returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare actor_id uuid := (select auth.uid());
declare archived_id uuid;
begin
  if actor_id is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if not exists (
    select 1 from public.workspaces w
    where w.id = target_workspace_id and w.type = 'business' and w.status = 'active'
  ) or not app_private.has_permission('transactions.create', target_workspace_id, null) then
    raise exception 'Business workspace write permission required' using errcode = '42501';
  end if;
  update public.business_suppliers s
  set archived_at = coalesce(s.archived_at, now()), updated_at = now()
  where s.id = target_supplier_id and s.workspace_id = target_workspace_id
  returning s.id into archived_id;
  if archived_id is null then raise exception 'Supplier not found' using errcode = 'P0002'; end if;
  return jsonb_build_object('id', archived_id, 'archived', true);
end;
$$;

revoke all on function public.list_business_suppliers(uuid) from public, anon;
revoke all on function public.upsert_business_supplier(uuid,uuid,text,text,text,text,text,text) from public, anon;
revoke all on function public.archive_business_supplier(uuid,uuid) from public, anon;
grant execute on function public.list_business_suppliers(uuid) to authenticated;
grant execute on function public.upsert_business_supplier(uuid,uuid,text,text,text,text,text,text) to authenticated;
grant execute on function public.archive_business_supplier(uuid,uuid) to authenticated;

commit;
