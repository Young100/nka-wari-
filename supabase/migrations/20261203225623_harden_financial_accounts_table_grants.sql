
revoke all privileges on table public.financial_accounts from public, anon, authenticated;
grant select, insert, update on table public.financial_accounts to authenticated;
grant all privileges on table public.financial_accounts to service_role;
