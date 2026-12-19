-- CI ONLY: verify the public PostgREST surface is narrow and invoker-only.
\set ON_ERROR_STOP on

do $postgrest_surface$
declare
  signatures text[] := array[
    'public.create_interspace_transfer(uuid,uuid,numeric,numeric,numeric,text,text,timestamp with time zone,numeric,text,text)',
    'public.accept_interspace_transfer(uuid)',
    'public.validate_transaction(uuid)',
    'public.reverse_interspace_transfer(uuid,text)',
    'public.reverse_transaction(uuid,text)'
  ];
  signature text;
  fn oid;
begin
  foreach signature in array signatures loop
    fn := to_regprocedure(signature);
    if fn is null then
      raise exception 'Public PostgREST wrapper missing: %', signature;
    end if;
    if (select prosecdef from pg_proc where oid=fn) then
      raise exception 'Public wrapper must be SECURITY INVOKER: %', signature;
    end if;
    if not has_function_privilege('authenticated',fn,'EXECUTE') then
      raise exception 'authenticated cannot execute wrapper: %', signature;
    end if;
    if has_function_privilege('anon',fn,'EXECUTE') then
      raise exception 'anon unexpectedly can execute wrapper: %', signature;
    end if;
    if has_function_privilege('public',fn,'EXECUTE') then
      raise exception 'PUBLIC unexpectedly can execute wrapper: %', signature;
    end if;
    if not exists (
      select 1 from pg_proc p
      where p.oid=fn and coalesce(array_to_string(p.proconfig,','),'') like '%search_path=%'
    ) then
      raise exception 'Wrapper must pin an empty search_path: %', signature;
    end if;
  end loop;

  if has_schema_privilege('anon','app_private','USAGE') then
    raise exception 'app_private must not be usable by anon';
  end if;
  if has_schema_privilege('authenticated','app_private','USAGE') is not true then
    raise exception 'authenticated requires app_private USAGE for invoker wrappers';
  end if;
end;
$postgrest_surface$;

select 'PASS: five authenticated SECURITY INVOKER wrappers; no anon/PUBLIC execute; app_private remains unexposed' as result;
