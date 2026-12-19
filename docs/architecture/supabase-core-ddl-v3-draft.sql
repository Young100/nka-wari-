-- Nka Wari — Supabase/PostgreSQL v2 core schema
-- STATUS: DESIGN DRAFT ONLY. DO NOT RUN AGAINST ANY DATABASE.
-- Target: Supabase Auth + PostgreSQL. This file is not an approved migration.
-- Prerequisites before execution:
--   1) create a dedicated non-production Supabase project;
--   2) validate the exact Supabase/PostgreSQL version and grants;
--   3) review all constraints/policies and write integration tests;
--   4) reconcile legacy IDs and data migration plan.
--
-- Money uses NUMERIC(18,2) to match the current Drizzle schema.
-- The XOF fractional-unit policy remains a product decision (see companion doc).

begin;

-- gen_random_uuid() is provided by supported PostgreSQL versions.

-- ---------------------------------------------------------------------------
-- 1. Identity: auth.users is the sole authentication identity source.
-- ---------------------------------------------------------------------------

create table public.profiles (
  id uuid primary key references auth.users(id) on delete restrict,
  email text,
  full_name text,
  default_currency text not null default 'XOF'
    check (default_currency in ('XOF', 'EUR', 'USD')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- 2. Spaces, activities and custom collaborator permissions.
-- ---------------------------------------------------------------------------

create table public.personal_spaces (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null unique references auth.users(id) on delete restrict,
  label text not null default 'Mon Espace Personnel',
  primary_currency text not null default 'XOF'
    check (primary_currency in ('XOF', 'EUR', 'USD')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, owner_user_id)
);

create table public.business_spaces (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references auth.users(id) on delete restrict,
  name text not null,
  legal_form text not null default 'ENTREPRISE INDIVIDUELLE',
  ifu_number text,
  rccm_number text,
  country_code char(2) not null default 'BF',
  primary_currency text not null default 'XOF'
    check (primary_currency in ('XOF', 'EUR', 'USD')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, owner_user_id)
);

create table public.activities (
  id uuid primary key default gen_random_uuid(),
  business_space_id uuid not null references public.business_spaces(id) on delete restrict,
  code text not null,
  name text not null,
  sector text not null,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, business_space_id)
);

create unique index uq_activities_business_space_code_norm
  on public.activities (business_space_id, upper(btrim(code)));

create table public.workspace_members (
  id uuid primary key default gen_random_uuid(),
  business_space_id uuid not null references public.business_spaces(id) on delete restrict,
  user_id uuid not null references auth.users(id) on delete restrict,
  role text not null check (role in ('ADMIN', 'ACCOUNTANT', 'MEMBER')),
  status text not null default 'INVITED'
    check (status in ('INVITED', 'ACTIVE', 'SUSPENDED', 'REVOKED')),
  invited_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_space_id, user_id),
  unique (id, business_space_id, user_id)
);

-- Catalog prevents misspelled or invented permission keys.
create table public.permission_catalog (
  permission_key text primary key,
  description text not null
);

insert into public.permission_catalog(permission_key, description) values
  ('space.read', 'Read the professional space'),
  ('activities.read', 'Read activities'),
  ('activities.write', 'Create and update activities'),
  ('members.read', 'Read workspace members'),
  ('members.manage', 'Invite, suspend, revoke and manage members'),
  ('accounts.read', 'Read financial accounts'),
  ('accounts.write', 'Create and update financial accounts'),
  ('ledger.read', 'Read the financial journal and transfers'),
  ('ledger.write', 'Create financial entries and transfers');

create table public.workspace_member_permissions (
  id uuid primary key default gen_random_uuid(),
  membership_id uuid not null references public.workspace_members(id) on delete cascade,
  permission_key text not null references public.permission_catalog(permission_key) on delete restrict,
  effect text not null check (effect in ('ALLOW', 'DENY')),
  created_at timestamptz not null default now(),
  unique (membership_id, permission_key)
);

-- Security-definer helper avoids recursive RLS evaluation through memberships.
-- The caller's JWT identity is always auth.uid(); no user ID is accepted from UI.
create or replace function public.has_business_space_permission(
  p_business_space_id uuid,
  p_permission_key text
) returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
  select
    exists (
      select 1
      from public.business_spaces bs
      where bs.id = p_business_space_id
        and bs.owner_user_id = auth.uid()
    )
    or exists (
      select 1
      from public.workspace_members wm
      join public.workspace_member_permissions wmp
        on wmp.membership_id = wm.id
      where wm.business_space_id = p_business_space_id
        and wm.user_id = auth.uid()
        and wm.status = 'ACTIVE'
        and wmp.permission_key = p_permission_key
        and wmp.effect = 'ALLOW'
        and not exists (
          select 1
          from public.workspace_member_permissions deny_perm
          where deny_perm.membership_id = wm.id
            and deny_perm.permission_key = p_permission_key
            and deny_perm.effect = 'DENY'
        )
    );
$$;

revoke all on function public.has_business_space_permission(uuid, text) from public, anon;
grant execute on function public.has_business_space_permission(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Financial accounts, transfers and append-only transaction journal.
-- ---------------------------------------------------------------------------

create table public.financial_accounts (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references auth.users(id) on delete restrict,
  personal_space_id uuid,
  business_space_id uuid,
  activity_id uuid,
  name text not null,
  account_kind text not null
    check (account_kind in ('CASH', 'BANK', 'MOBILE_MONEY_MANUAL', 'SAVINGS')),
  provider_name text,
  currency text not null check (currency in ('XOF', 'EUR', 'USD')),
  is_archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (
    (personal_space_id is not null and business_space_id is null and activity_id is null)
    or
    (personal_space_id is null and business_space_id is not null)
  ),
  foreign key (personal_space_id, owner_user_id)
    references public.personal_spaces(id, owner_user_id) on delete restrict,
  foreign key (business_space_id, owner_user_id)
    references public.business_spaces(id, owner_user_id) on delete restrict,
  foreign key (activity_id, business_space_id)
    references public.activities(id, business_space_id) on delete restrict,
  unique (id, owner_user_id, currency)
);

-- Financial account identity is immutable. Moving an account would detach its journal history.
create or replace function public.reject_financial_account_scope_change()
returns trigger language plpgsql set search_path = pg_catalog, public as $$
begin
  if new.owner_user_id is distinct from old.owner_user_id
     or new.personal_space_id is distinct from old.personal_space_id
     or new.business_space_id is distinct from old.business_space_id
     or new.activity_id is distinct from old.activity_id
     or new.currency is distinct from old.currency then
    raise exception 'Financial account owner, scope, activity and currency are immutable; create a new account instead.'
      using errcode = '55000';
  end if;
  return new;
end;
$$;
create trigger trg_financial_accounts_scope_immutable
before update on public.financial_accounts
for each row execute function public.reject_financial_account_scope_change();

-- One transfer is one atomic business operation. Its two ledger entries are
-- created together by a privileged SQL function in the next implementation lot.
create table public.transfers (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references auth.users(id) on delete restrict,
  created_by_user_id uuid not null references auth.users(id) on delete restrict,
  source_account_id uuid not null,
  target_account_id uuid not null,
  amount numeric(18,2) not null check (amount > 0 and (currency <> 'XOF' or amount = trunc(amount))),
  currency text not null check (currency in ('XOF', 'EUR', 'USD')),
  reference_code text not null,
  label text not null,
  idempotency_key text not null,
  occurred_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  check (source_account_id <> target_account_id),
  foreign key (source_account_id, owner_user_id, currency)
    references public.financial_accounts(id, owner_user_id, currency) on delete restrict,
  foreign key (target_account_id, owner_user_id, currency)
    references public.financial_accounts(id, owner_user_id, currency) on delete restrict,
  unique (owner_user_id, idempotency_key),
  unique (owner_user_id, reference_code),
  unique (id, owner_user_id)
);

create table public.transactions (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references auth.users(id) on delete restrict,
  created_by_user_id uuid not null references auth.users(id) on delete restrict,
  account_id uuid not null,
  personal_space_id uuid,
  business_space_id uuid,
  activity_id uuid,
  direction text not null check (direction in ('CREDIT', 'DEBIT')),
  entry_kind text not null
    check (entry_kind in ('INCOME', 'EXPENSE', 'TRANSFER', 'COMPENSATION', 'OPENING_BALANCE')),
  amount numeric(18,2) not null check (amount > 0 and (currency <> 'XOF' or amount = trunc(amount))),
  currency text not null check (currency in ('XOF', 'EUR', 'USD')),
  category text not null,
  label text not null,
  channel text not null default 'MANUAL'
    check (channel in ('CASH', 'BANK_TRANSFER', 'MOBILE_MONEY_MANUAL', 'MANUAL', 'OTHER')),
  reference_code text,
  transfer_id uuid,
  reversal_of_id uuid,
  idempotency_key text not null,
  occurred_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  check (
    (personal_space_id is not null and business_space_id is null and activity_id is null)
    or
    (personal_space_id is null and business_space_id is not null)
  ),
  check (
    (entry_kind = 'TRANSFER' and transfer_id is not null)
    or
    (entry_kind <> 'TRANSFER' and transfer_id is null)
  ),
  check (
    (entry_kind = 'COMPENSATION' and reversal_of_id is not null)
    or
    (entry_kind <> 'COMPENSATION' and reversal_of_id is null)
  ),
  foreign key (account_id, owner_user_id, currency)
    references public.financial_accounts(id, owner_user_id, currency) on delete restrict,
  foreign key (activity_id, business_space_id)
    references public.activities(id, business_space_id) on delete restrict,
  foreign key (transfer_id, owner_user_id)
    references public.transfers(id, owner_user_id) on delete restrict,
  foreign key (reversal_of_id) references public.transactions(id) on delete restrict,
  unique (owner_user_id, idempotency_key)
);

-- MATCH SIMPLE skips a composite FK when any component is NULL.
-- Therefore validate the nullable personal/business scope against the account
-- explicitly, while the non-null FK above enforces account/owner/currency.
create or replace function public.assert_transaction_account_scope()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
declare
  v_personal_space_id uuid;
  v_business_space_id uuid;
  v_activity_id uuid;
begin
  select fa.personal_space_id, fa.business_space_id, fa.activity_id
    into v_personal_space_id, v_business_space_id, v_activity_id
  from public.financial_accounts fa
  where fa.id = new.account_id
    and fa.owner_user_id = new.owner_user_id
    and fa.currency = new.currency;

  if not found then
    raise exception 'Financial account not found for owner and currency.'
      using errcode = '23503';
  end if;

  if v_personal_space_id is distinct from new.personal_space_id
     or v_business_space_id is distinct from new.business_space_id then
    raise exception 'Transaction scope must match its financial account.'
      using errcode = '23514';
  end if;

  if v_activity_id is not null and new.activity_id is distinct from v_activity_id then
    raise exception 'Transaction activity must match the account activity.'
      using errcode = '23514';
  end if;

  return new;
end;
$$;

create trigger trg_transactions_account_scope
before insert on public.transactions
for each row execute function public.assert_transaction_account_scope();

create unique index uq_transactions_reversal_once
  on public.transactions(reversal_of_id)
  where reversal_of_id is not null;

create unique index uq_transactions_reference
  on public.transactions(owner_user_id, reference_code)
  where reference_code is not null;

create unique index uq_transactions_transfer_direction
  on public.transactions(transfer_id, direction)
  where transfer_id is not null;

create index ix_transactions_account_occurred
  on public.transactions(account_id, occurred_at desc);

create index ix_transactions_business_space_occurred
  on public.transactions(business_space_id, occurred_at desc)
  where business_space_id is not null;

create index ix_transactions_personal_space_occurred
  on public.transactions(personal_space_id, occurred_at desc)
  where personal_space_id is not null;

create index ix_accounts_business_space
  on public.financial_accounts(business_space_id)
  where business_space_id is not null;

create index ix_workspace_members_user_status
  on public.workspace_members(user_id, status);

-- Idempotency is scoped to the authenticated actor and operation, not to the
-- financial owner. JSONB stores the canonical business request so a retry can
-- be compared structurally without relying on a client-provided digest.
create table public.financial_idempotency_keys (
  id uuid primary key default gen_random_uuid(),
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  operation text not null
    check (operation in ('MANUAL_TRANSACTION', 'TRANSFER', 'COMPENSATION')),
  idempotency_key text not null
    check (length(idempotency_key) between 8 and 128),
  request_payload jsonb not null
    check (jsonb_typeof(request_payload) = 'object'),
  status text not null default 'PROCESSING'
    check (status in ('PROCESSING', 'COMPLETED')),
  result_id uuid,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  check (
    (status = 'PROCESSING' and result_id is null and completed_at is null)
    or
    (status = 'COMPLETED' and result_id is not null and completed_at is not null)
  ),
  unique (actor_user_id, operation, idempotency_key)
);

-- Journal immutability: no UPDATE or DELETE, including for drafts.
-- Corrections must be represented by a new compensating transaction.
create or replace function public.reject_transaction_mutation()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  raise exception 'Financial transactions are immutable; create a compensating entry.'
    using errcode = '55000';
end;
$$;

create trigger trg_transactions_immutable
before update or delete on public.transactions
for each row execute function public.reject_transaction_mutation();

-- ---------------------------------------------------------------------------
-- 4. Row-level security: owner and explicit space permission.
-- ---------------------------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.personal_spaces enable row level security;
alter table public.business_spaces enable row level security;
alter table public.activities enable row level security;
alter table public.workspace_members enable row level security;
alter table public.workspace_member_permissions enable row level security;
alter table public.financial_accounts enable row level security;
alter table public.transfers enable row level security;
alter table public.transactions enable row level security;
alter table public.permission_catalog enable row level security;
alter table public.financial_idempotency_keys enable row level security;

create policy permission_catalog_read on public.permission_catalog
  for select to authenticated using (true);

create policy profiles_select_self on public.profiles
  for select to authenticated using (id = auth.uid());
create policy profiles_insert_self on public.profiles
  for insert to authenticated with check (id = auth.uid());
create policy profiles_update_self on public.profiles
  for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

create policy personal_spaces_owner_all on public.personal_spaces
  for all to authenticated
  using (owner_user_id = auth.uid())
  with check (owner_user_id = auth.uid());

create policy business_spaces_read on public.business_spaces
  for select to authenticated
  using (public.has_business_space_permission(id, 'space.read'));
create policy business_spaces_owner_insert on public.business_spaces
  for insert to authenticated with check (owner_user_id = auth.uid());
create policy business_spaces_owner_update on public.business_spaces
  for update to authenticated
  using (owner_user_id = auth.uid()) with check (owner_user_id = auth.uid());

create policy activities_read on public.activities
  for select to authenticated
  using (public.has_business_space_permission(business_space_id, 'activities.read'));
create policy activities_write on public.activities
  for insert to authenticated
  with check (public.has_business_space_permission(business_space_id, 'activities.write'));
create policy activities_update on public.activities
  for update to authenticated
  using (public.has_business_space_permission(business_space_id, 'activities.write'))
  with check (public.has_business_space_permission(business_space_id, 'activities.write'));

create policy workspace_members_read on public.workspace_members
  for select to authenticated
  using (
    user_id = auth.uid()
    or public.has_business_space_permission(business_space_id, 'members.read')
    or public.has_business_space_permission(business_space_id, 'members.manage')
  );
-- Managers invite/suspend/revoke; only the invited identity may accept.
create or replace function public.guard_workspace_member_lifecycle()
returns trigger language plpgsql set search_path = pg_catalog, public, auth as $$
declare
  v_actor uuid := auth.uid();
  v_manager boolean;
begin
  if tg_op = 'INSERT' then
    if v_actor is not null and (new.status <> 'INVITED' or new.invited_by <> v_actor) then
      raise exception 'A manager may only create an invitation in INVITED status.'
        using errcode = '42501';
    end if;
    return new;
  end if;
  if new.business_space_id is distinct from old.business_space_id
     or new.user_id is distinct from old.user_id
     or new.invited_by is distinct from old.invited_by
     or new.created_at is distinct from old.created_at then
    raise exception 'Membership identity fields are immutable.' using errcode = '55000';
  end if;
  if v_actor is null then return new; end if;
  if v_actor = old.user_id and old.status = 'INVITED'
     and new.status = 'ACTIVE' and new.role = old.role then
    return new;
  end if;
  v_manager := public.has_business_space_permission(old.business_space_id, 'members.manage');
  if v_manager then
    if old.status = 'REVOKED' and new.status <> 'REVOKED' then
      raise exception 'Revoked memberships are terminal and cannot be reactivated.'
        using errcode = '22023';
    end if;
    if old.status = 'SUSPENDED' and new.status not in ('SUSPENDED', 'REVOKED') then
      raise exception 'Suspended memberships may only remain suspended or be revoked.'
        using errcode = '22023';
    end if;
    if new.status = 'ACTIVE' and old.status <> 'ACTIVE' then
      raise exception 'Only the invited user may accept an invitation.' using errcode = '42501';
    end if;
    return new;
  end if;
  raise exception 'Not authorized to change this membership.' using errcode = '42501';
end;
$$;
create trigger trg_workspace_member_lifecycle
before insert or update on public.workspace_members
for each row execute function public.guard_workspace_member_lifecycle();

drop policy workspace_members_owner_manage on public.workspace_members;
create policy workspace_members_manager_invite on public.workspace_members
  for insert to authenticated
  with check (status = 'INVITED' and invited_by = auth.uid()
    and public.has_business_space_permission(business_space_id, 'members.manage'));
create policy workspace_members_manager_update on public.workspace_members
  for update to authenticated
  using (public.has_business_space_permission(business_space_id, 'members.manage'))
  with check (public.has_business_space_permission(business_space_id, 'members.manage'));
create policy workspace_members_invitee_accept on public.workspace_members
  for update to authenticated
  using (user_id = auth.uid() and status = 'INVITED')
  with check (user_id = auth.uid() and status = 'ACTIVE');

create policy member_permissions_read on public.workspace_member_permissions
  for select to authenticated
  using (
    exists (
      select 1 from public.workspace_members wm
      where wm.id = membership_id and wm.user_id = auth.uid()
    )
    or exists (
      select 1 from public.workspace_members wm
      where wm.id = membership_id
        and public.has_business_space_permission(wm.business_space_id, 'members.manage')
    )
  );
create policy member_permissions_manage on public.workspace_member_permissions
  for all to authenticated
  using (
    exists (
      select 1 from public.workspace_members wm
      where wm.id = membership_id
        and public.has_business_space_permission(wm.business_space_id, 'members.manage')
    )
  )
  with check (
    exists (
      select 1 from public.workspace_members wm
      where wm.id = membership_id
        and public.has_business_space_permission(wm.business_space_id, 'members.manage')
    )
  );

create policy accounts_read on public.financial_accounts
  for select to authenticated
  using (
    (personal_space_id is not null and exists (
      select 1 from public.personal_spaces ps
      where ps.id = personal_space_id and ps.owner_user_id = auth.uid()
    ))
    or
    (business_space_id is not null
      and public.has_business_space_permission(business_space_id, 'accounts.read'))
  );
create policy accounts_insert on public.financial_accounts
  for insert to authenticated
  with check (
    owner_user_id = auth.uid()
    and (
      (personal_space_id is not null and exists (
        select 1 from public.personal_spaces ps
        where ps.id = personal_space_id and ps.owner_user_id = auth.uid()
      ))
      or
      (business_space_id is not null
        and public.has_business_space_permission(business_space_id, 'accounts.write'))
    )
  );
create policy accounts_update on public.financial_accounts
  for update to authenticated
  using (
    (personal_space_id is not null and owner_user_id = auth.uid())
    or (business_space_id is not null
      and public.has_business_space_permission(business_space_id, 'accounts.write'))
  )
  with check (
    (personal_space_id is not null and owner_user_id = auth.uid())
    or (business_space_id is not null
      and public.has_business_space_permission(business_space_id, 'accounts.write'))
  );

-- SECURITY DEFINER helper evaluates both account scopes without being blocked
-- by the accounts table's independent RLS policy. It never accepts a caller ID.
create or replace function public.can_read_transfer(
  p_owner_user_id uuid,
  p_source_account_id uuid,
  p_target_account_id uuid
) returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, auth
as $$
  select
    p_owner_user_id is not null
    and auth.uid() is not null
    and (
      select count(*) = 2
      from public.financial_accounts fa
      where fa.id in (p_source_account_id, p_target_account_id)
        and fa.owner_user_id = p_owner_user_id
        and (
          (fa.personal_space_id is not null and exists (
            select 1 from public.personal_spaces ps
            where ps.id = fa.personal_space_id and ps.owner_user_id = auth.uid()
          ))
          or
          (fa.business_space_id is not null
            and public.has_business_space_permission(fa.business_space_id, 'ledger.read'))
        )
    );
$$;

revoke all on function public.can_read_transfer(uuid, uuid, uuid) from public, anon;
grant execute on function public.can_read_transfer(uuid, uuid, uuid) to authenticated;

create policy transfers_read on public.transfers
  for select to authenticated
  using (
    public.can_read_transfer(owner_user_id, source_account_id, target_account_id)
  );

create policy transactions_read on public.transactions
  for select to authenticated
  using (
    (personal_space_id is not null and exists (
      select 1 from public.personal_spaces ps
      where ps.id = personal_space_id and ps.owner_user_id = auth.uid()
    ))
    or
    (business_space_id is not null
      and public.has_business_space_permission(business_space_id, 'ledger.read'))
  );

-- Deliberately no direct INSERT/UPDATE/DELETE policies for transfers.
-- Transfer and journal writes must be exposed through reviewed atomic RPCs.
-- In particular, never grant UPDATE or DELETE on transactions to an app role.

-- ---------------------------------------------------------------------------
-- 5. Explicit client grants (review against the target Supabase defaults).
-- ---------------------------------------------------------------------------

revoke all on public.transactions from anon, authenticated;
grant select on public.transactions to authenticated;

revoke all on public.transfers from anon, authenticated;
grant select on public.transfers to authenticated;

-- Permission catalog is readable but never mutable by application clients.
revoke all on public.permission_catalog from anon, authenticated;
grant select on public.permission_catalog to authenticated;

-- Idempotency keys are private RPC implementation state. No direct client
-- reads or writes; SECURITY DEFINER functions owned by the migration role
-- perform the necessary operations after checking auth.uid().
revoke all on public.financial_idempotency_keys from anon, authenticated;

commit;

-- NOT IMPLEMENTED IN THIS FOUNDATION FILE:
-- - create_profile / personal-space provisioning trigger;
-- - atomic create_transfer RPC (insert transfer + exactly two ledger entries);
-- - create_manual_transaction / compensate_transaction RPCs;
-- - permissions catalog and role-to-permission seeding;
-- - document counters;
-- - module tables (budgets, savings, CRM, invoices, suppliers, R2 metadata);
-- - Full Supabase Auth / PostgREST integration and service-role boundary tests.
--
-- Do not treat the absence of these functions as permission to write directly
-- to the tables. The application must not ship ledger mutations until RPCs exist.
