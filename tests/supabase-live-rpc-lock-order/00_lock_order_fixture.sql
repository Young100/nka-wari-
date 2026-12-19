-- CI ONLY: minimal fixture for the exact ordered account-lock primitive.
\set ON_ERROR_STOP on

do $roles$
begin
 if not exists(select 1 from pg_catalog.pg_roles where rolname='anon') then execute 'create role anon nologin'; end if;
 if not exists(select 1 from pg_catalog.pg_roles where rolname='authenticated') then execute 'create role authenticated nologin'; end if;
 if not exists(select 1 from pg_catalog.pg_roles where rolname='service_role') then execute 'create role service_role nologin'; end if;
end
$roles$;

create schema app_private;
create table public.financial_accounts(id uuid primary key);
create table public.transactions(id uuid primary key);
create table public.transaction_entries(
 transaction_id uuid not null references public.transactions(id),
 financial_account_id uuid not null references public.financial_accounts(id),
 primary key(transaction_id,financial_account_id)
);
create table public.interspace_transfers(
 id uuid primary key,
 source_transaction_id uuid not null references public.transactions(id),
 destination_transaction_id uuid not null references public.transactions(id)
);

create or replace function app_private.lock_financial_accounts_in_order(target_account_ids uuid[])
returns void language plpgsql security invoker set search_path=''
as $function$
declare account_id uuid;
begin
 for account_id in
  select distinct u.candidate_id
  from pg_catalog.unnest(coalesce(target_account_ids,'{}'::uuid[])) as u(candidate_id)
  where u.candidate_id is not null
  order by u.candidate_id
 loop
  perform 1 from public.financial_accounts fa where fa.id=account_id for update;
  if not found then
   raise exception 'Financial account not found: %',account_id using errcode='P0002';
  end if;
 end loop;
end;
$function$;

revoke all on function app_private.lock_financial_accounts_in_order(uuid[])
 from public,anon,authenticated,service_role;

insert into public.financial_accounts(id) values
 ('30000000-0000-4000-8000-000000000001'),
 ('30000000-0000-4000-8000-000000000002'),
 ('30000000-0000-4000-8000-000000000003');
insert into public.transactions(id) values
 ('40000000-0000-4000-8000-000000000001'),
 ('40000000-0000-4000-8000-000000000002'),
 ('40000000-0000-4000-8000-000000000003'),
 ('40000000-0000-4000-8000-000000000004');
insert into public.transaction_entries(transaction_id,financial_account_id) values
 ('40000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001'),
 ('40000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000002'),
 ('40000000-0000-4000-8000-000000000002','30000000-0000-4000-8000-000000000002'),
 ('40000000-0000-4000-8000-000000000002','30000000-0000-4000-8000-000000000003'),
 ('40000000-0000-4000-8000-000000000003','30000000-0000-4000-8000-000000000001'),
 ('40000000-0000-4000-8000-000000000004','30000000-0000-4000-8000-000000000003');
insert into public.interspace_transfers(id,source_transaction_id,destination_transaction_id)
values('50000000-0000-4000-8000-000000000001',
 '40000000-0000-4000-8000-000000000001',
 '40000000-0000-4000-8000-000000000002');
