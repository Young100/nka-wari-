-- Nka Wari — Supabase Auth provisioning v1
-- STATUS: IMPLEMENTATION DRAFT. CI-only validation; do not apply to a real
-- Supabase project until the migration and Auth/PostgREST review is approved.
--
-- This script is designed to run after the core DDL and before production
-- traffic. It is transactional: an Auth user insert and all provisioning rows
-- commit or roll back together.

begin;

-- Explicit marker avoids guessing from account names and preserves existing
-- user-created cash accounts. At most one system default exists per space.
alter table public.financial_accounts
  add column if not exists is_system_default boolean not null default false;

do $default_account_constraint$
begin
  if not exists (
    select 1 from pg_catalog.pg_constraint
    where conname = 'financial_accounts_system_default_check'
      and conrelid = 'public.financial_accounts'::regclass
  ) then
    alter table public.financial_accounts
      add constraint financial_accounts_system_default_check
      check (
        not is_system_default
        or (
          personal_space_id is not null
          and business_space_id is null
          and activity_id is null
          and account_kind = 'CASH'
          and currency = 'XOF'
        )
      );
  end if;
end
$default_account_constraint$;

create unique index if not exists uq_financial_accounts_personal_default_cash
  on public.financial_accounts (personal_space_id)
  where is_system_default = true;

-- Private helper. It is callable by the trigger and migration owner only.
-- The auth.users UUID is the sole source of identity; metadata supplies display
-- fields only and never controls ownership, role, permissions or access.
create or replace function public.provision_personal_space_for_auth_user(
  p_user_id uuid,
  p_email text,
  p_user_metadata jsonb
) returns void
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_personal_space_id uuid;
  v_default_account_id uuid;
  v_full_name text;
begin
  if p_user_id is null then
    raise exception 'Auth user ID is required.' using errcode = '22004';
  end if;

  v_full_name := coalesce(
    nullif(pg_catalog.btrim(p_user_metadata ->> 'full_name'), ''),
    nullif(pg_catalog.btrim(p_user_metadata ->> 'name'), '')
  );

  insert into public.profiles (id, email, full_name)
  values (p_user_id, p_email, v_full_name)
  on conflict (id) do nothing;

  insert into public.personal_spaces (owner_user_id, label, primary_currency)
  values (p_user_id, 'Mon Espace Personnel', 'XOF')
  on conflict (owner_user_id) do nothing
  returning id into v_personal_space_id;

  if v_personal_space_id is null then
    select ps.id
      into v_personal_space_id
    from public.personal_spaces ps
    where ps.owner_user_id = p_user_id
    for update;
  end if;

  if v_personal_space_id is null then
    raise exception 'Personal space provisioning failed for Auth user %.', p_user_id
      using errcode = '23503';
  end if;

  select fa.id
    into v_default_account_id
  from public.financial_accounts fa
  where fa.personal_space_id = v_personal_space_id
    and fa.is_system_default = true
  for update;

  if v_default_account_id is null then
    -- Adopt the oldest existing XOF cash account instead of creating a
    -- duplicate for a legacy user who already has a cash account.
    select fa.id
      into v_default_account_id
    from public.financial_accounts fa
    where fa.personal_space_id = v_personal_space_id
      and fa.account_kind = 'CASH'
      and fa.currency = 'XOF'
      and fa.is_archived = false
    order by fa.created_at, fa.id
    limit 1
    for update;

    if v_default_account_id is not null then
      update public.financial_accounts
      set is_system_default = true
      where id = v_default_account_id;
    else
      insert into public.financial_accounts (
        owner_user_id,
        personal_space_id,
        name,
        account_kind,
        currency,
        is_system_default
      )
      values (
        p_user_id,
        v_personal_space_id,
        'Caisse principale',
        'CASH',
        'XOF',
        true
      )
      on conflict (personal_space_id) where is_system_default = true
      do nothing;
    end if;
  end if;
end;
$$;

revoke all on function public.provision_personal_space_for_auth_user(uuid, text, jsonb)
  from public, anon, authenticated;

-- Trigger entry point is also private. The trigger executes in the same
-- transaction as the auth.users INSERT, so a provisioning failure aborts signup.
create or replace function public.handle_new_auth_user_provisioning()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  perform public.provision_personal_space_for_auth_user(
    new.id,
    new.email,
    new.raw_user_meta_data
  );
  return new;
end;
$$;

revoke all on function public.handle_new_auth_user_provisioning()
  from public, anon, authenticated;

drop trigger if exists on_auth_user_created_provisioning on auth.users;
create trigger on_auth_user_created_provisioning
after insert on auth.users
for each row
execute function public.handle_new_auth_user_provisioning();

-- Backfill existing Auth identities idempotently. Existing personal spaces are
-- reused; no opening-balance transaction or financial history is fabricated.
do $backfill$
declare
  v_user record;
begin
  for v_user in
    select u.id, u.email, u.raw_user_meta_data
    from auth.users u
    order by u.id
  loop
    perform public.provision_personal_space_for_auth_user(
      v_user.id,
      v_user.email,
      v_user.raw_user_meta_data
    );
  end loop;
end
$backfill$;

commit;

-- Security notes:
-- - No client EXECUTE grant is issued on either SECURITY DEFINER function.
-- - The trigger is the only application-facing entry point.
-- - Professional spaces are deliberately not provisioned here.
-- - No OPENING_BALANCE transaction is inserted; the new cash account starts
--   with no journal entries and therefore a zero computed balance.
-- - External effects (email, webhook, notification) must run asynchronously
--   after commit, never inside this Auth trigger.
