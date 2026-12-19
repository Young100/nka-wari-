-- CI/local bootstrap only. This schema existed on the deployed project
-- before the first tracked migration and is intentionally not a historical migration.
-- Match the observed live owner and ACL exactly.

create schema if not exists app_private authorization postgres;
alter schema app_private owner to postgres;

revoke all on schema app_private from public, anon, authenticated, service_role;
grant usage on schema app_private to authenticated;
