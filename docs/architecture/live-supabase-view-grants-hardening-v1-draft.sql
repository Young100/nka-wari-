-- Nka Wari — hardening des privilèges de la vue de solde disponible
-- DRAFT ONLY — DO NOT APPLY TO THE REMOTE PROJECT YET.
-- Source: live Supabase catalog audit, 2026-12-19.
-- This is an additive privilege correction; it does not alter data or view definitions.
--
-- Preconditions:
--   - Confirm the target schema still has public.account_available_balances.
--   - Review this migration against the complete checked-in migration history.
--   - Test on a disposable PostgreSQL/Supabase-compatible database first.
--
-- Expected access:
--   anon: no privileges on account_available_balances
--   authenticated: SELECT only
--   service_role: existing elevated privileges remain unchanged

REVOKE ALL PRIVILEGES
ON TABLE public.account_available_balances
FROM anon, authenticated;

GRANT SELECT
ON TABLE public.account_available_balances
TO authenticated;

DO $view_grants_check$
BEGIN
  IF has_table_privilege('anon', 'public.account_available_balances', 'SELECT')
     OR has_table_privilege('anon', 'public.account_available_balances', 'INSERT')
     OR has_table_privilege('anon', 'public.account_available_balances', 'UPDATE')
     OR has_table_privilege('anon', 'public.account_available_balances', 'DELETE')
     OR has_table_privilege('anon', 'public.account_available_balances', 'TRUNCATE')
     OR has_table_privilege('anon', 'public.account_available_balances', 'REFERENCES')
     OR has_table_privilege('anon', 'public.account_available_balances', 'TRIGGER')
     OR has_table_privilege('anon', 'public.account_available_balances', 'MAINTAIN') THEN
    RAISE EXCEPTION 'anon retains an unexpected privilege on account_available_balances';
  END IF;

  IF NOT has_table_privilege('authenticated', 'public.account_available_balances', 'SELECT') THEN
    RAISE EXCEPTION 'authenticated must retain SELECT on account_available_balances';
  END IF;

  IF has_table_privilege('authenticated', 'public.account_available_balances', 'INSERT')
     OR has_table_privilege('authenticated', 'public.account_available_balances', 'UPDATE')
     OR has_table_privilege('authenticated', 'public.account_available_balances', 'DELETE')
     OR has_table_privilege('authenticated', 'public.account_available_balances', 'TRUNCATE')
     OR has_table_privilege('authenticated', 'public.account_available_balances', 'REFERENCES')
     OR has_table_privilege('authenticated', 'public.account_available_balances', 'TRIGGER')
     OR has_table_privilege('authenticated', 'public.account_available_balances', 'MAINTAIN') THEN
    RAISE EXCEPTION 'authenticated retains an unexpected mutation or DDL privilege on account_available_balances';
  END IF;

  IF has_table_privilege('anon', 'public.account_balances', 'SELECT') THEN
    RAISE EXCEPTION 'anon unexpectedly has SELECT on account_balances';
  END IF;

  IF NOT has_table_privilege('authenticated', 'public.account_balances', 'SELECT') THEN
    RAISE EXCEPTION 'authenticated must retain SELECT on account_balances';
  END IF;

  -- This correction must not alter the existing service_role privileges.
  IF NOT has_table_privilege('service_role', 'public.account_available_balances', 'SELECT')
     OR NOT has_table_privilege('service_role', 'public.account_available_balances', 'INSERT')
     OR NOT has_table_privilege('service_role', 'public.account_available_balances', 'UPDATE')
     OR NOT has_table_privilege('service_role', 'public.account_available_balances', 'DELETE')
     OR NOT has_table_privilege('service_role', 'public.account_available_balances', 'TRUNCATE')
     OR NOT has_table_privilege('service_role', 'public.account_available_balances', 'REFERENCES')
     OR NOT has_table_privilege('service_role', 'public.account_available_balances', 'TRIGGER')
     OR NOT has_table_privilege('service_role', 'public.account_available_balances', 'MAINTAIN') THEN
    RAISE EXCEPTION 'service_role privileges changed unexpectedly on account_available_balances';
  END IF;
END;
$view_grants_check$;
