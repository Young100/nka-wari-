-- DRAFT ONLY: narrow PostgREST entry points for financial SECURITY DEFINER RPCs.
-- Apply only after reference-foundation and RPC lock-order/idempotency drafts.
-- Do not expose app_private in supabase/config.toml.

begin;

do $preflight$
declare
  required_functions text[] := array[
    'app_private.create_interspace_transfer(uuid,uuid,numeric,numeric,numeric,text,text,timestamp with time zone,numeric,text,text)',
    'app_private.accept_interspace_transfer(uuid)',
    'app_private.validate_transaction(uuid)',
    'app_private.reverse_interspace_transfer(uuid,text)',
    'app_private.reverse_transaction(uuid,text)'
  ];
  item text;
begin
  if not exists (select 1 from pg_namespace where nspname='app_private') then
    raise exception 'Required private schema app_private is missing';
  end if;
  foreach item in array required_functions loop
    if to_regprocedure(item) is null then
      raise exception 'Required private RPC is missing: %', item;
    end if;
  end loop;
  if not has_schema_privilege('authenticated','app_private','USAGE') then
    raise exception 'authenticated must retain USAGE on app_private for invoker wrappers';
  end if;
end;
$preflight$;

create or replace function public.create_interspace_transfer(
  target_source_account_id uuid,
  target_destination_account_id uuid,
  target_source_amount numeric,
  target_destination_amount numeric,
  target_exchange_rate numeric default null,
  target_exchange_rate_source text default null,
  target_exchange_rate_provider text default null,
  target_exchange_rate_at timestamptz default null,
  target_fee_amount numeric default 0,
  target_idempotency_key text default null,
  target_note text default null
)
returns jsonb
language sql
security invoker
set search_path to ''
as $function$
  select app_private.create_interspace_transfer(
    $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11
  );
$function$;

create or replace function public.accept_interspace_transfer(target_transfer_id uuid)
returns jsonb
language sql
security invoker
set search_path to ''
as $function$
  select app_private.accept_interspace_transfer($1);
$function$;

create or replace function public.validate_transaction(target_transaction_id uuid)
returns jsonb
language sql
security invoker
set search_path to ''
as $function$
  select app_private.validate_transaction($1);
$function$;

create or replace function public.reverse_interspace_transfer(
  target_transfer_id uuid,
  target_reason text
)
returns jsonb
language sql
security invoker
set search_path to ''
as $function$
  select app_private.reverse_interspace_transfer($1,$2);
$function$;

create or replace function public.reverse_transaction(
  target_transaction_id uuid,
  target_reason text
)
returns jsonb
language sql
security invoker
set search_path to ''
as $function$
  select app_private.reverse_transaction($1,$2);
$function$;

revoke all on function public.create_interspace_transfer(uuid,uuid,numeric,numeric,numeric,text,text,timestamptz,numeric,text,text) from public, anon, authenticated;
revoke all on function public.accept_interspace_transfer(uuid) from public, anon, authenticated;
revoke all on function public.validate_transaction(uuid) from public, anon, authenticated;
revoke all on function public.reverse_interspace_transfer(uuid,text) from public, anon, authenticated;
revoke all on function public.reverse_transaction(uuid,text) from public, anon, authenticated;

grant execute on function public.create_interspace_transfer(uuid,uuid,numeric,numeric,numeric,text,text,timestamptz,numeric,text,text) to authenticated;
grant execute on function public.accept_interspace_transfer(uuid) to authenticated;
grant execute on function public.validate_transaction(uuid) to authenticated;
grant execute on function public.reverse_interspace_transfer(uuid,text) to authenticated;
grant execute on function public.reverse_transaction(uuid,text) to authenticated;

notify pgrst, 'reload schema';
commit;
