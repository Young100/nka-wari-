-- CI ONLY: reduced but rowtype-complete fixture for compiling the live RPC draft.
\set ON_ERROR_STOP on

do $roles$
begin
 if not exists(select 1 from pg_catalog.pg_roles where rolname='anon') then execute 'create role anon nologin'; end if;
 if not exists(select 1 from pg_catalog.pg_roles where rolname='authenticated') then execute 'create role authenticated nologin'; end if;
 if not exists(select 1 from pg_catalog.pg_roles where rolname='service_role') then execute 'create role service_role nologin'; end if;
end
$roles$;

create schema auth;
create schema app_private;

create or replace function auth.uid()
returns uuid language sql stable
as $function$
 select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
$function$;

create or replace function app_private.has_permission(text,uuid,uuid)
returns boolean language sql stable
set search_path=''
as $function$ select true $function$;

create table public.workspaces(
 id uuid primary key,
 type text,
 status text
);

create table public.financial_accounts(
 id uuid primary key,
 workspace_id uuid,
 workspace_type text,
 activity_id uuid,
 status text,
 currency text
);

create table public.transactions(
 id uuid primary key default gen_random_uuid(),
 workspace_id uuid,
 workspace_type text,
 activity_id uuid,
 transaction_type text,
 status text default 'draft',
 amount numeric,
 currency text,
 financial_account_id uuid,
 destination_account_id uuid,
 destination_currency text,
 transfer_status text,
 fee_amount numeric default 0,
 fee_currency text,
 exchange_rate numeric,
 amount_received numeric,
 description text,
 transaction_date timestamptz default now(),
 interspace_transfer_id uuid,
 related_transaction_id uuid,
 reversal_of_transaction_id uuid,
 correction_reason text,
 created_by uuid,
 created_at timestamptz default now(),
 updated_at timestamptz default now(),
 validated_by uuid,
 validated_at timestamptz,
 requires_second_approval boolean default false,
 adjustment_direction text,
 reference text not null default 'CI-NW'
);

create table public.transaction_entries(
 id uuid primary key default gen_random_uuid(),
 transaction_id uuid,
 financial_account_id uuid,
 amount numeric,
 currency text,
 entry_role text,
 reversal_of_entry_id uuid
);

create table public.interspace_transfers(
 id uuid primary key default gen_random_uuid(),
 source_workspace_id uuid,
 source_workspace_type text,
 source_activity_id uuid,
 source_account_id uuid,
 destination_workspace_id uuid,
 destination_workspace_type text,
 destination_activity_id uuid,
 destination_account_id uuid,
 requested_by uuid,
 source_amount numeric,
 source_currency text,
 destination_amount numeric,
 destination_currency text,
 exchange_rate numeric,
 exchange_rate_source text,
 exchange_rate_provider text,
 exchange_rate_at timestamptz,
 fee_amount numeric,
 fee_currency text,
 idempotency_key text,
 note text,
 status text default 'pending_acceptance',
 expires_at timestamptz default (now()+interval '7 days'),
 responded_by uuid,
 responded_at timestamptz,
 reject_reason text,
 source_transaction_id uuid,
 destination_transaction_id uuid,
 created_at timestamptz default now(),
 updated_at timestamptz default now(),
 reversed_at timestamptz,
 reversed_by uuid,
 source_reversal_transaction_id uuid,
 destination_reversal_transaction_id uuid,
 reversal_reason text,
 reference text not null default 'CI-TRF',
 constraint interspace_transfers_idempotency_key_check
  check(idempotency_key is null or char_length(idempotency_key) between 8 and 200)
);

create unique index interspace_transfers_source_idempotency_uidx
 on public.interspace_transfers(source_workspace_id,idempotency_key)
 where idempotency_key is not null;

create or replace function public.ci_noop_reference_trigger()
returns trigger language plpgsql as $function$
begin
 return new;
end;
$function$;

create trigger transactions_assign_reference
before insert on public.transactions
for each row execute function public.ci_noop_reference_trigger();

create trigger interspace_transfers_assign_reference
before insert on public.interspace_transfers
for each row execute function public.ci_noop_reference_trigger();

-- CI-only delay forces concurrent calls with the same key but disjoint account
-- pairs to collide at the unique index after both have passed the pre-check.
create or replace function public.ci_delay_idempotency_collision()
returns trigger language plpgsql as $function$
begin
 if new.idempotency_key='ci-concurrent-collision' then
  perform pg_sleep(0.4);
 end if;
 return new;
end;
$function$;

create trigger zz_ci_delay_idempotency_collision
before insert on public.interspace_transfers
for each row execute function public.ci_delay_idempotency_collision();

insert into public.workspaces(id,type,status) values
 ('20000000-0000-4000-8000-000000000001','business','active'),
 ('20000000-0000-4000-8000-000000000002','personal','active');

insert into public.financial_accounts(id,workspace_id,workspace_type,activity_id,status,currency) values
 ('30000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','business',null,'active','XOF'),
 ('30000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000001','business',null,'active','XOF'),
 ('30000000-0000-4000-8000-000000000003','20000000-0000-4000-8000-000000000002','personal',null,'active','XOF'),
 ('30000000-0000-4000-8000-000000000004','20000000-0000-4000-8000-000000000002','personal',null,'active','XOF');

insert into public.transactions(id,workspace_id,workspace_type,transaction_type,status,reference) values
 ('40000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','business','transfer','validated','TRF-CI-1'),
 ('40000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000001','business','transfer','validated','TRF-CI-2'),
 ('40000000-0000-4000-8000-000000000003','20000000-0000-4000-8000-000000000001','business','income','validated','NW-CI-3'),
 ('40000000-0000-4000-8000-000000000004','20000000-0000-4000-8000-000000000002','personal','income','validated','NW-CI-4');

insert into public.transaction_entries(transaction_id,financial_account_id) values
 ('40000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001'),
 ('40000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000002'),
 ('40000000-0000-4000-8000-000000000002','30000000-0000-4000-8000-000000000002'),
 ('40000000-0000-4000-8000-000000000002','30000000-0000-4000-8000-000000000003'),
 ('40000000-0000-4000-8000-000000000003','30000000-0000-4000-8000-000000000001'),
 ('40000000-0000-4000-8000-000000000004','30000000-0000-4000-8000-000000000003');
