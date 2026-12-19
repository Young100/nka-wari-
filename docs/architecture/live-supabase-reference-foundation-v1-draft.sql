-- Nka Wari — Références documentaires live (draft v1)
-- CIBLE : schéma Supabase live UUID/workspaces/auth.uid()/app_private.
-- STATUT : brouillon non appliqué. Ne pas exécuter sur production avant revue,
-- tests CI sur fixture live, vérification du diff de schéma et accord explicite.
-- Aucun DDL du core v3 ni aucune migration historique n'est requis ici.

begin;

-- 1. Registre et compteurs privés. Les références sont uniques à travers les
-- transactions, transferts inter-espaces et codes d'activité d'un même workspace.
create table if not exists app_private.document_counters (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  prefix text not null,
  period_year integer not null,
  last_value integer not null default 0,
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),
  constraint document_counters_prefix_check
    check (prefix = any (array['NW','TRF','ACT']::text[])),
  constraint document_counters_period_check
    check (
      (prefix = 'ACT' and period_year = 0)
      or (prefix in ('NW','TRF') and period_year between 2000 and 9999)
    ),
  constraint document_counters_last_value_check check (last_value >= 0),
  constraint document_counters_pkey primary key (workspace_id, prefix, period_year)
);

create table if not exists app_private.document_reference_registry (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  prefix text not null,
  period_year integer not null,
  sequence_number integer,
  reference text not null,
  resource_kind text not null,
  resource_id uuid not null,
  created_at timestamptz not null default pg_catalog.now(),
  constraint document_reference_registry_prefix_check
    check (prefix = any (array['NW','TRF','ACT']::text[])),
  constraint document_reference_registry_period_check
    check (
      (prefix = 'ACT' and period_year = 0)
      or (prefix in ('NW','TRF') and period_year between 2000 and 9999)
    ),
  constraint document_reference_registry_sequence_check
    check (sequence_number is null or sequence_number between 1 and 999999),
  constraint document_reference_registry_resource_check
    check (
      (prefix = 'ACT' and resource_kind = 'activity')
      or (prefix = 'NW' and resource_kind = 'transaction')
      or (prefix = 'TRF' and resource_kind in ('transaction','interspace_transfer'))
    ),
  constraint document_reference_registry_reference_check
    check (pg_catalog.char_length(pg_catalog.btrim(reference)) between 2 and 40),
  constraint document_reference_registry_workspace_reference_key
    unique (workspace_id, reference),
  constraint document_reference_registry_resource_key
    unique (resource_kind, resource_id)
);

create unique index if not exists document_reference_registry_sequence_uidx
  on app_private.document_reference_registry
    (workspace_id, prefix, period_year, sequence_number)
  where sequence_number is not null;

revoke all privileges on table app_private.document_counters
  from public, anon, authenticated, service_role;
revoke all privileges on table app_private.document_reference_registry
  from public, anon, authenticated, service_role;

-- 2. Helper privé : un appel par ressource, atomique et réentrant pour le même
-- resource_id. La fonction n'est jamais exposée comme RPC client.
create or replace function app_private.allocate_document_reference(
  target_workspace_id uuid,
  target_prefix text,
  target_year integer,
  target_resource_kind text,
  target_resource_id uuid
)
returns text
language plpgsql
security definer
set search_path = ''
as $function$
declare
  existing_reference text;
  next_sequence integer;
  candidate_reference text;
  workspace_kind text;
begin
  if target_workspace_id is null or target_resource_id is null
     or target_prefix is null or target_year is null or target_resource_kind is null then
    raise exception 'Workspace and resource identifiers are required'
      using errcode = '22023';
  end if;

  if target_prefix not in ('NW','TRF','ACT') then
    raise exception 'Unsupported document reference prefix'
      using errcode = '22023';
  end if;

  if (target_prefix = 'ACT' and target_year <> 0)
     or (target_prefix in ('NW','TRF') and target_year not between 2000 and 9999) then
    raise exception 'Invalid document reference period'
      using errcode = '22023';
  end if;

  if not (
    (target_prefix = 'ACT' and target_resource_kind = 'activity')
    or (target_prefix = 'NW' and target_resource_kind = 'transaction')
    or (target_prefix = 'TRF' and target_resource_kind in ('transaction','interspace_transfer'))
  ) then
    raise exception 'Reference prefix does not match resource type'
      using errcode = '22023';
  end if;

  select w.type into workspace_kind
  from public.workspaces w
  where w.id = target_workspace_id;

  if not found then
    raise exception 'Reference workspace not found' using errcode = '23503';
  end if;

  if target_prefix = 'ACT' and workspace_kind <> 'business' then
    raise exception 'Activity references require a business workspace'
      using errcode = '23514';
  end if;

  select r.reference into existing_reference
  from app_private.document_reference_registry r
  where r.workspace_id = target_workspace_id
    and r.prefix = target_prefix
    and r.period_year = target_year
    and r.resource_kind = target_resource_kind
    and r.resource_id = target_resource_id;

  if found then
    return existing_reference;
  end if;

  loop
    insert into app_private.document_counters as counter_row
      (workspace_id, prefix, period_year, last_value, updated_at)
    values
      (target_workspace_id, target_prefix, target_year, 1, pg_catalog.now())
    on conflict (workspace_id, prefix, period_year)
    do update set
      last_value = counter_row.last_value + 1,
      updated_at = pg_catalog.now()
    returning last_value into next_sequence;

    if next_sequence > 999999 then
      raise exception 'Document reference sequence exhausted for %/%/%',
        target_workspace_id, target_prefix, target_year
        using errcode = '22003';
    end if;

    if target_prefix = 'ACT' then
      candidate_reference := 'ACT-' || pg_catalog.lpad(next_sequence::text, 2, '0');
    else
      candidate_reference := target_prefix || '-' || target_year::text || '-'
        || pg_catalog.lpad(next_sequence::text, 6, '0');
    end if;

    -- ACT autorise les codes manuels. Une séquence automatique saute donc
    -- toute référence déjà réservée manuellement (ex. ACT-01).
    exit when not exists (
      select 1
      from app_private.document_reference_registry r
      where r.workspace_id = target_workspace_id
        and r.reference = candidate_reference
    );
  end loop;

  insert into app_private.document_reference_registry
    (workspace_id, prefix, period_year, sequence_number,
     reference, resource_kind, resource_id)
  values
    (target_workspace_id, target_prefix, target_year, next_sequence,
     candidate_reference, target_resource_kind, target_resource_id);

  return candidate_reference;
end;
$function$;

revoke all on function app_private.allocate_document_reference(uuid,text,integer,text,uuid)
  from public, anon, authenticated, service_role;

-- 3. Colonne code ACT. Nullable pour permettre une transition additive ; les
-- activités existantes sont backfillées dans cette migration.
alter table public.business_activities
  add column if not exists code text;

-- 4. Backfill des références déjà présentes : seuls les formats canoniques
-- NW/TRF sont admis. Toute référence historique non conforme bloque la migration
-- pour une réconciliation explicite plutôt que de la réécrire silencieusement.
do $preflight$
begin
  if exists (
    select 1
    from public.transactions t
    where t.reference is not null
      and (
        t.reference !~ '^(NW|TRF)-[0-9]{4}-[0-9]{6}$'
        or (t.transaction_type = 'transfer' and t.reference !~ '^TRF-')
        or (t.transaction_type <> 'transfer' and t.reference !~ '^NW-')
      )
  ) then
    raise exception 'Existing transaction references need manual reconciliation before reference foundation migration';
  end if;
end;
$preflight$;

insert into app_private.document_reference_registry
  (workspace_id, prefix, period_year, sequence_number,
   reference, resource_kind, resource_id)
select
  t.workspace_id,
  pg_catalog.split_part(t.reference, '-', 1),
  pg_catalog.split_part(t.reference, '-', 2)::integer,
  pg_catalog.split_part(t.reference, '-', 3)::integer,
  t.reference,
  'transaction',
  t.id
from public.transactions t
where t.reference is not null
on conflict (resource_kind, resource_id) do nothing;

insert into app_private.document_counters as counter_row
  (workspace_id, prefix, period_year, last_value, updated_at)
select
  r.workspace_id, r.prefix, r.period_year,
  pg_catalog.max(r.sequence_number), pg_catalog.now()
from app_private.document_reference_registry r
where r.sequence_number is not null
group by r.workspace_id, r.prefix, r.period_year
on conflict (workspace_id, prefix, period_year)
do update set
  last_value = greatest(
    counter_row.last_value,
    excluded.last_value
  ),
  updated_at = pg_catalog.now();

-- Attribuer NW aux transactions existantes sans référence.
do $backfill_transactions$
declare
  item record;
  allocated_reference text;
  period_year integer;
begin
  for item in
    select t.id, t.workspace_id, t.transaction_type, t.transaction_date
    from public.transactions t
    where t.reference is null
    order by t.workspace_id, t.transaction_date, t.created_at, t.id
  loop
    period_year := pg_catalog.date_part(
      'year', item.transaction_date at time zone 'UTC'
    )::integer;

    allocated_reference := app_private.allocate_document_reference(
      item.workspace_id,
      case when item.transaction_type = 'transfer' then 'TRF' else 'NW' end,
      period_year,
      'transaction',
      item.id
    );

    update public.transactions
    set reference = allocated_reference
    where id = item.id;
  end loop;
end;
$backfill_transactions$;

-- Référence TRF sur le parent inter-espace.
alter table public.interspace_transfers
  add column if not exists reference text;

-- Si une version antérieure du champ reference existe déjà, conserver ses
-- valeurs canoniques et les inscrire avant de poursuivre.
do $preflight_interspace$
begin
  if exists (
    select 1
    from public.interspace_transfers it
    where it.reference is not null
      and it.reference !~ '^TRF-[0-9]{4}-[0-9]{6}$'
  ) then
    raise exception 'Existing interspace transfer references need manual reconciliation';
  end if;
end;
$preflight_interspace$;

insert into app_private.document_reference_registry
  (workspace_id, prefix, period_year, sequence_number,
   reference, resource_kind, resource_id)
select
  it.source_workspace_id,
  'TRF',
  pg_catalog.split_part(it.reference, '-', 2)::integer,
  pg_catalog.split_part(it.reference, '-', 3)::integer,
  it.reference,
  'interspace_transfer',
  it.id
from public.interspace_transfers it
where it.reference is not null
on conflict (resource_kind, resource_id) do nothing;

insert into app_private.document_counters
  (workspace_id, prefix, period_year, last_value, updated_at)
select
  r.workspace_id, r.prefix, r.period_year,
  pg_catalog.max(r.sequence_number), pg_catalog.now()
from app_private.document_reference_registry r
where r.sequence_number is not null
group by r.workspace_id, r.prefix, r.period_year
on conflict (workspace_id, prefix, period_year)
do update set
  last_value = greatest(
    app_private.document_counters.last_value,
    excluded.last_value
  ),
  updated_at = pg_catalog.now();

do $backfill_interspace_transfers$
declare
  item record;
  allocated_reference text;
  period_year integer;
begin
  for item in
    select it.id, it.source_workspace_id, it.created_at
    from public.interspace_transfers it
    where it.reference is null
    order by it.source_workspace_id, it.created_at, it.id
  loop
    period_year := pg_catalog.date_part(
      'year', item.created_at at time zone 'UTC'
    )::integer;

    allocated_reference := app_private.allocate_document_reference(
      item.source_workspace_id, 'TRF', period_year,
      'interspace_transfer', item.id
    );

    update public.interspace_transfers
    set reference = allocated_reference
    where id = item.id;
  end loop;
end;
$backfill_interspace_transfers$;

-- Backfill ACT des activités déjà présentes. Les codes personnalisés n'existent
-- pas dans la table live actuelle ; cette première migration crée les codes
-- séquentiels pour les anciennes lignes sans code.
do $backfill_activities$
declare
  item record;
  allocated_reference text;
begin
  for item in
    select ba.id, ba.workspace_id
    from public.business_activities ba
    where ba.code is null
    order by ba.workspace_id, ba.created_at, ba.id
  loop
    allocated_reference := app_private.allocate_document_reference(
      item.workspace_id, 'ACT', 0, 'activity', item.id
    );

    update public.business_activities
    set code = allocated_reference
    where id = item.id;
  end loop;
end;
$backfill_activities$;

-- 5. Triggers d'attribution serveur et d'immuabilité des références.
create or replace function app_private.assign_business_activity_code()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  normalized_code text;
  manual_sequence integer;
begin
  if tg_op = 'UPDATE' then
    if new.code is distinct from old.code then
      raise exception 'Activity code is immutable after creation'
        using errcode = '55000';
    end if;
    return new;
  end if;

  if new.code is null or pg_catalog.btrim(new.code) = '' then
    new.code := app_private.allocate_document_reference(
      new.workspace_id, 'ACT', 0, 'activity', new.id
    );
    return new;
  end if;

  normalized_code := pg_catalog.upper(pg_catalog.btrim(new.code));

  if pg_catalog.char_length(normalized_code) not between 2 and 16
     or normalized_code !~ '^[A-Z0-9][A-Z0-9-]{0,14}[A-Z0-9]$'
     or normalized_code ~ '^ACT-0+$'
     or normalized_code ~ '^ACT-[0-9]$' then
    raise exception 'Invalid activity code format'
      using errcode = '23514';
  end if;

  new.code := normalized_code;
  manual_sequence := null;

  if normalized_code ~ '^ACT-[0-9]{2,6}$' then
    if normalized_code = 'ACT-' || pg_catalog.lpad(
      pg_catalog.substr(normalized_code, 5)::integer::text, 2, '0'
    ) then
      manual_sequence := pg_catalog.substr(normalized_code, 5)::integer;
    end if;
  end if;

  insert into app_private.document_reference_registry
    (workspace_id, prefix, period_year, sequence_number,
     reference, resource_kind, resource_id)
  values
    (new.workspace_id, 'ACT', 0, manual_sequence,
     normalized_code, 'activity', new.id);

  return new;
end;
$function$;

create or replace function app_private.assign_transaction_reference()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  target_prefix text;
  target_year integer;
begin
  if tg_op = 'UPDATE' then
    if new.reference is distinct from old.reference then
      raise exception 'Transaction reference is immutable'
        using errcode = '55000';
    end if;
    return new;
  end if;

  target_prefix := case
    when new.transaction_type = 'transfer' then 'TRF'
    else 'NW'
  end;

  target_year := pg_catalog.date_part(
    'year', new.transaction_date at time zone 'UTC'
  )::integer;

  new.reference := app_private.allocate_document_reference(
    new.workspace_id, target_prefix, target_year, 'transaction', new.id
  );

  return new;
end;
$function$;

create or replace function app_private.assign_interspace_transfer_reference()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  target_year integer;
begin
  if tg_op = 'UPDATE' then
    if new.reference is distinct from old.reference then
      raise exception 'Interspace transfer reference is immutable'
        using errcode = '55000';
    end if;
    return new;
  end if;

  target_year := pg_catalog.date_part(
    'year', new.created_at at time zone 'UTC'
  )::integer;

  new.reference := app_private.allocate_document_reference(
    new.source_workspace_id, 'TRF', target_year,
    'interspace_transfer', new.id
  );

  return new;
end;
$function$;

revoke all on function app_private.assign_business_activity_code()
  from public, anon, authenticated, service_role;
revoke all on function app_private.assign_transaction_reference()
  from public, anon, authenticated, service_role;
revoke all on function app_private.assign_interspace_transfer_reference()
  from public, anon, authenticated, service_role;

drop trigger if exists business_activities_assign_code on public.business_activities;
create trigger business_activities_assign_code
before insert or update on public.business_activities
for each row execute function app_private.assign_business_activity_code();

drop trigger if exists transactions_assign_reference on public.transactions;
create trigger transactions_assign_reference
before insert or update on public.transactions
for each row execute function app_private.assign_transaction_reference();

drop trigger if exists interspace_transfers_assign_reference on public.interspace_transfers;
create trigger interspace_transfers_assign_reference
before insert or update on public.interspace_transfers
for each row execute function app_private.assign_interspace_transfer_reference();

-- 6. Indexes d'unicité visibles au niveau des tables métier. Le registre privé
-- garantit en plus l'unicité commune entre types de ressources d'un workspace.
create unique index if not exists business_activities_workspace_code_uidx
  on public.business_activities (workspace_id, pg_catalog.upper(code))
  where code is not null;

create unique index if not exists transactions_workspace_reference_uidx
  on public.transactions (workspace_id, reference)
  where reference is not null;

create unique index if not exists interspace_transfers_source_reference_uidx
  on public.interspace_transfers (source_workspace_id, reference)
  where reference is not null;

comment on table app_private.document_counters is
  'Compteurs atomiques privés des références NW, TRF et ACT.';
comment on table app_private.document_reference_registry is
  'Registre privé garantissant l’unicité des références entre ressources d’un workspace.';
comment on column public.business_activities.code is
  'Code activité ACT manuel ou séquentiel ; immuable après création.';
comment on column public.interspace_transfers.reference is
  'Référence TRF du transfert inter-espace, attribuée côté serveur.';

commit;

  ) then
    raise exception 'Existing interspace transfer references need manual reconciliation';
  end if;
end;
$preflight_interspace$;

insert into app_private.document_reference_registry
  (workspace_id, prefix, period_year, sequence_number,
   reference, resource_kind, resource_id)
select
  it.source_workspace_id,
  'TRF',
  pg_catalog.split_part(it.reference, '-', 2)::integer,
  pg_catalog.split_part(it.reference, '-', 3)::integer,
  it.reference,
  'interspace_transfer',
  it.id
from public.interspace_transfers it
where it.reference is not null
on conflict (resource_kind, resource_id) do nothing;

insert into app_private.document_counters
  (workspace_id, prefix, period_year, last_value, updated_at)
select
  r.workspace_id, r.prefix, r.period_year,
  pg_catalog.max(r.sequence_number), pg_catalog.now()
from app_private.document_reference_registry r
where r.sequence_number is not null
group by r.workspace_id, r.prefix, r.period_year
on conflict (workspace_id, prefix, period_year)
do update set
  last_value = greatest(
    app_private.document_counters.last_value,
    excluded.last_value
  ),
  updated_at = pg_catalog.now();

-- Référence TRF sur le parent inter-espace. La table live n'avait pas encore
-- cette colonne ; les demandes existantes sont numérotées selon created_at UTC.
alter table public.interspace_transfers
  add column if not exists reference text;

do $backfill_interspace_transfers$
declare
  item record;
  allocated_reference text;
  period_year integer;
begin
  for item in
    select it.id, it.source_workspace_id, it.created_at
    from public.interspace_transfers it
    where it.reference is null
    order by it.source_workspace_id, it.created_at, it.id
  loop
    period_year := pg_catalog.date_part(
      'year', item.created_at at time zone 'UTC'
    )::integer;

    allocated_reference := app_private.allocate_document_reference(
      item.source_workspace_id, 'TRF', period_year,
      'interspace_transfer', item.id
    );

    update public.interspace_transfers
    set reference = allocated_reference
    where id = item.id;
  end loop;
end;
$backfill_interspace_transfers$;

-- Backfill ACT des activités déjà présentes. Les codes personnalisés n'existent
-- pas dans la table live actuelle ; cette première migration crée les codes
-- séquentiels pour les anciennes lignes sans code.
do $backfill_activities$
declare
  item record;
  allocated_reference text;
begin
  for item in
    select ba.id, ba.workspace_id
    from public.business_activities ba
    where ba.code is null
    order by ba.workspace_id, ba.created_at, ba.id
  loop
    allocated_reference := app_private.allocate_document_reference(
      item.workspace_id, 'ACT', 0, 'activity', item.id
    );

    update public.business_activities
    set code = allocated_reference
    where id = item.id;
  end loop;
end;
$backfill_activities$;

-- 5. Triggers d'attribution serveur et d'immuabilité des références.
create or replace function app_private.assign_business_activity_code()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  normalized_code text;
  manual_sequence integer;
begin
  if tg_op = 'UPDATE' then
    if new.code is distinct from old.code then
      raise exception 'Activity code is immutable after creation'
        using errcode = '55000';
    end if;
    return new;
  end if;

  if new.code is null or pg_catalog.btrim(new.code) = '' then
    new.code := app_private.allocate_document_reference(
      new.workspace_id, 'ACT', 0, 'activity', new.id
    );
    return new;
  end if;

  normalized_code := pg_catalog.upper(pg_catalog.btrim(new.code));

  if pg_catalog.char_length(normalized_code) not between 2 and 16
     or normalized_code !~ '^[A-Z0-9][A-Z0-9-]{0,14}[A-Z0-9]$'
     or normalized_code ~ '^ACT-0+$'
     or normalized_code ~ '^ACT-[0-9]$' then
    raise exception 'Invalid activity code format'
      using errcode = '23514';
  end if;

  new.code := normalized_code;
  manual_sequence := null;

  if normalized_code ~ '^ACT-[0-9]{2,6}$' then
    if normalized_code = 'ACT-' || pg_catalog.lpad(
      pg_catalog.substr(normalized_code, 5)::integer::text, 2, '0'
    ) then
      manual_sequence := pg_catalog.substr(normalized_code, 5)::integer;
    end if;
  end if;

  insert into app_private.document_reference_registry
    (workspace_id, prefix, period_year, sequence_number,
     reference, resource_kind, resource_id)
  values
    (new.workspace_id, 'ACT', 0, manual_sequence,
     normalized_code, 'activity', new.id);

  return new;
end;
$function$;

create or replace function app_private.assign_transaction_reference()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  target_prefix text;
  target_year integer;
begin
  if tg_op = 'UPDATE' then
    if new.reference is distinct from old.reference then
      raise exception 'Transaction reference is immutable'
        using errcode = '55000';
    end if;
    return new;
  end if;

  target_prefix := case
    when new.transaction_type = 'transfer' then 'TRF'
    else 'NW'
  end;

  target_year := pg_catalog.date_part(
    'year', new.transaction_date at time zone 'UTC'
  )::integer;

  new.reference := app_private.allocate_document_reference(
    new.workspace_id, target_prefix, target_year, 'transaction', new.id
  );

  return new;
end;
$function$;

create or replace function app_private.assign_interspace_transfer_reference()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  target_year integer;
begin
  if tg_op = 'UPDATE' then
    if new.reference is distinct from old.reference then
      raise exception 'Interspace transfer reference is immutable'
        using errcode = '55000';
    end if;
    return new;
  end if;

  target_year := pg_catalog.date_part(
    'year', new.created_at at time zone 'UTC'
  )::integer;

  new.reference := app_private.allocate_document_reference(
    new.source_workspace_id, 'TRF', target_year,
    'interspace_transfer', new.id
  );

  return new;
end;
$function$;

revoke all on function app_private.assign_business_activity_code()
  from public, anon, authenticated, service_role;
revoke all on function app_private.assign_transaction_reference()
  from public, anon, authenticated, service_role;
revoke all on function app_private.assign_interspace_transfer_reference()
  from public, anon, authenticated, service_role;

drop trigger if exists business_activities_assign_code on public.business_activities;
create trigger business_activities_assign_code
before insert or update on public.business_activities
for each row execute function app_private.assign_business_activity_code();

drop trigger if exists transactions_assign_reference on public.transactions;
create trigger transactions_assign_reference
before insert or update on public.transactions
for each row execute function app_private.assign_transaction_reference();

drop trigger if exists interspace_transfers_assign_reference on public.interspace_transfers;
create trigger interspace_transfers_assign_reference
before insert or update on public.interspace_transfers
for each row execute function app_private.assign_interspace_transfer_reference();

-- 6. Indexes d'unicité visibles au niveau des tables métier. Le registre privé
-- garantit en plus l'unicité commune entre types de ressources d'un workspace.
create unique index if not exists business_activities_workspace_code_uidx
  on public.business_activities (workspace_id, pg_catalog.upper(code))
  where code is not null;

create unique index if not exists transactions_workspace_reference_uidx
  on public.transactions (workspace_id, reference)
  where reference is not null;

create unique index if not exists interspace_transfers_source_reference_uidx
  on public.interspace_transfers (source_workspace_id, reference)
  where reference is not null;

comment on table app_private.document_counters is
  'Compteurs atomiques privés des références NW, TRF et ACT.';
comment on table app_private.document_reference_registry is
  'Registre privé garantissant l’unicité des références entre ressources d’un workspace.';
comment on column public.business_activities.code is
  'Code activité ACT manuel ou séquentiel ; immuable après création.';
comment on column public.interspace_transfers.reference is
  'Référence TRF du transfert inter-espace, attribuée côté serveur.';

commit;
