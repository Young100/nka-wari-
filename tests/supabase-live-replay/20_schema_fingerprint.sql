select jsonb_pretty(jsonb_build_object(
  'columns', coalesce((
    select jsonb_agg(jsonb_build_object(
      'table_schema',table_schema,'table_name',table_name,'ordinal_position',ordinal_position,
      'column_name',column_name,'data_type',data_type,'udt_schema',udt_schema,'udt_name',udt_name,
      'is_nullable',is_nullable,'column_default',column_default,'character_maximum_length',character_maximum_length,
      'numeric_precision',numeric_precision,'numeric_scale',numeric_scale
    ) order by table_name,ordinal_position)
    from information_schema.columns where table_schema='public'
  ),'[]'::jsonb),
  'constraints', coalesce((
    select jsonb_agg(jsonb_build_object(
      'table_name',c.relname,'constraint_name',con.conname,'constraint_type',con.contype,
      'definition',pg_get_constraintdef(con.oid,true),'validated',con.convalidated
    ) order by c.relname,con.conname)
    from pg_constraint con join pg_class c on c.oid=con.conrelid
    join pg_namespace n on n.oid=c.relnamespace where n.nspname='public'
  ),'[]'::jsonb),
  'indexes', coalesce((
    select jsonb_agg(jsonb_build_object('table_name',tablename,'index_name',indexname,'definition',indexdef)
      order by tablename,indexname)
    from pg_indexes where schemaname='public'
  ),'[]'::jsonb),
  'policies', coalesce((
    select jsonb_agg(jsonb_build_object(
      'table_name',tablename,'policy_name',policyname,'command',cmd,'roles',roles,
      'using',qual,'with_check',with_check
    ) order by tablename,policyname)
    from pg_policies where schemaname='public'
  ),'[]'::jsonb),
  'triggers', coalesce((
    select jsonb_agg(jsonb_build_object(
      'table_name',c.relname,'trigger_name',t.tgname,'definition',pg_get_triggerdef(t.oid,true)
    ) order by c.relname,t.tgname)
    from pg_trigger t join pg_class c on c.oid=t.tgrelid
    join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and not t.tgisinternal
  ),'[]'::jsonb),
  'functions', coalesce((
    select jsonb_agg(jsonb_build_object(
      'schema',n.nspname,'name',p.proname,'identity_arguments',pg_get_function_identity_arguments(p.oid),
      'result',pg_get_function_result(p.oid),'security_definer',p.prosecdef,'volatility',p.provolatile,
      'config',p.proconfig,'definition',pg_get_functiondef(p.oid)
    ) order by n.nspname,p.proname,pg_get_function_identity_arguments(p.oid))
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname in ('public','app_private')
  ),'[]'::jsonb),
  'views', coalesce((
    select jsonb_agg(jsonb_build_object(
      'view_name',c.relname,'definition',pg_get_viewdef(c.oid,true),'options',c.reloptions
    ) order by c.relname)
    from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relkind='v'
  ),'[]'::jsonb),
  'rls_tables', coalesce((
    select jsonb_agg(jsonb_build_object(
      'table_name',c.relname,'rls_enabled',c.relrowsecurity,'rls_forced',c.relforcerowsecurity
    ) order by c.relname)
    from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relkind in ('r','p')
  ),'[]'::jsonb),
  'enum_types', coalesce((
    select jsonb_agg(jsonb_build_object(
      'schema',n.nspname,'type_name',t.typname,
      'labels',(select jsonb_agg(e.enumlabel order by e.enumsortorder) from pg_enum e where e.enumtypid=t.oid)
    ) order by n.nspname,t.typname)
    from pg_type t join pg_namespace n on n.oid=t.typnamespace
    where n.nspname in ('public','app_private') and t.typtype='e'
  ),'[]'::jsonb),
  'extensions', coalesce((
    select jsonb_agg(jsonb_build_object('name',e.extname,'schema',n.nspname) order by e.extname)
    from pg_extension e join pg_namespace n on n.oid=e.extnamespace
    where e.extname in ('pg_cron')
  ),'[]'::jsonb)
)) as schema_fingerprint;