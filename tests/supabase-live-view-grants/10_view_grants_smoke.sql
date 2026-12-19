-- CI ONLY: run after applying the view-grants hardening draft.
\set ON_ERROR_STOP on

do $acl$
begin
  if has_table_privilege('anon','public.account_available_balances','SELECT')
     or has_table_privilege('anon','public.account_available_balances','INSERT')
     or has_table_privilege('anon','public.account_available_balances','UPDATE')
     or has_table_privilege('anon','public.account_available_balances','DELETE')
     or has_table_privilege('anon','public.account_available_balances','TRUNCATE')
     or has_table_privilege('anon','public.account_available_balances','REFERENCES')
     or has_table_privilege('anon','public.account_available_balances','TRIGGER')
     or has_table_privilege('anon','public.account_available_balances','MAINTAIN') then
    raise exception 'anon still has privileges on account_available_balances';
  end if;

  if not has_table_privilege('authenticated','public.account_available_balances','SELECT') then
    raise exception 'authenticated lost SELECT on account_available_balances';
  end if;

  if has_table_privilege('authenticated','public.account_available_balances','INSERT')
     or has_table_privilege('authenticated','public.account_available_balances','UPDATE')
     or has_table_privilege('authenticated','public.account_available_balances','DELETE')
     or has_table_privilege('authenticated','public.account_available_balances','TRUNCATE')
     or has_table_privilege('authenticated','public.account_available_balances','REFERENCES')
     or has_table_privilege('authenticated','public.account_available_balances','TRIGGER')
     or has_table_privilege('authenticated','public.account_available_balances','MAINTAIN') then
    raise exception 'authenticated retains unexpected mutation or DDL privileges';
  end if;

  if has_table_privilege('anon','public.account_balances','SELECT') then
    raise exception 'anon unexpectedly has SELECT on account_balances';
  end if;

  if not has_table_privilege('authenticated','public.account_balances','SELECT') then
    raise exception 'authenticated lost SELECT on account_balances';
  end if;

  if not has_table_privilege('service_role','public.account_available_balances','SELECT')
     or not has_table_privilege('service_role','public.account_available_balances','INSERT')
     or not has_table_privilege('service_role','public.account_available_balances','UPDATE')
     or not has_table_privilege('service_role','public.account_available_balances','DELETE')
     or not has_table_privilege('service_role','public.account_available_balances','TRUNCATE')
     or not has_table_privilege('service_role','public.account_available_balances','REFERENCES')
     or not has_table_privilege('service_role','public.account_available_balances','TRIGGER')
     or not has_table_privilege('service_role','public.account_available_balances','MAINTAIN') then
    raise exception 'service_role privileges were not preserved';
  end if;
end
$acl$;

-- Authenticated can read through the security-invoker views, but underlying
-- table RLS still filters rows.
set role authenticated;
select count(*) as visible_account_balances from public.account_balances;
select count(*) as visible_available_balances from public.account_available_balances;
reset role;

select 'Account balance view grants hardening tests passed' as result;
