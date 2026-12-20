# Supabase security and migration reproducibility audit

## Scope and date

Read-only audit of hosted Supabase project `mpsbzyiewkfanjmisogt` and the
repository as of 2026-12-20. No SQL was executed that changes database state.
No secrets or user rows were read.

## 1. Migration reproducibility blocker

The hosted Supabase project reports 31 applied migration versions, all dated
2026-12-03, covering identity/workspaces, permission engine, financial
accounts, transaction ledger, interspace transfers, balance views and
hardening fixes.

The repository contains legacy Drizzle/PostgreSQL scripts under
`src/db/sql/` and `drizzle/`, but no canonical `supabase/migrations/`
directory containing the 31 hosted migration files. Those legacy SQL files
use the older integer-ID/Firebase schema and are not a substitute for the
hosted Supabase migration history.

Consequences:

- A clean local Supabase instance cannot currently be reconstructed from the
  repository alone.
- A future migration cannot be safely reviewed against a reproducible
  baseline until the exact hosted migration source files are recovered and
  committed in their original order.
- Do not run `supabase db pull` and blindly commit its output as a substitute
  for original migrations. First compare the pulled schema with the hosted
  migration history and preserve provenance.
- Do not apply a new provisioning migration to staging or production until
  the baseline is reproducible and tested locally.

## 2. RLS and grants observed

RLS is enabled on all 11 inspected public tables:

- `activity_members`
- `business_activities`
- `financial_accounts`
- `financial_overdraft_settings`
- `interspace_transfers`
- `permission_audit_logs`
- `transaction_entries`
- `transactions`
- `user_profiles`
- `workspace_members`
- `workspaces`

RLS is not forced on these tables. The application must therefore never use a
table-owner or RLS-bypassing database credential for ordinary end-user
queries. `service_role` also bypasses RLS and must not be used as the normal
request data-access identity.

Observed policy design:

- Workspace and activity reads are membership/permission scoped.
- Account reads/writes are permission scoped.
- Transaction header inserts are permission scoped; draft/pending updates are
  separately constrained.
- Transaction entry rows have a SELECT policy but no direct authenticated
  INSERT/UPDATE/DELETE policies.
- Interspace transfer rows are SELECT-only for authenticated clients.
- Financial overdraft settings are SELECT-only for authenticated clients.
- Profile reads/updates are own-profile scoped.
- Workspace members are readable only by members; no direct authenticated
  membership mutation policy was found in the inspected policy set.

This is consistent with a design where critical posting, transfer, reversal,
and permission mutations are performed through narrowly granted database
functions rather than arbitrary client writes.

## 3. Views and balance calculation

Both balance views use `security_invoker=true`, so their queries execute
under the caller's privileges and underlying RLS remains relevant.

- `account_balances` grants SELECT to `authenticated` and
  `service_role`; no SELECT grant to `anon` was found.
- `account_available_balances` also grants broad table privileges to
  `anon`. However, its security-invoker behavior means underlying table RLS
  still applies, and the balance functions reject a caller with
  `auth.uid() IS NULL`. This is not proof of a data leak, but the anon grant
  is unnecessary and should be removed in a separately reviewed hardening
  migration after confirming no intended anonymous use.

The balance functions verify an authenticated actor and
`accounts.read` permission for the requested account before summing only
validated ledger entries. Reserved outgoing amounts are calculated separately.
The application must not replace these functions with an unscoped aggregate.

## 4. Function execution surface

The inspected `app_private` schema grants USAGE to `authenticated`, not
`anon`. The inspected security-definer functions use an empty
`search_path` and schema-qualified object references. Authenticated EXECUTE
is granted to selected permission, balance, posting, reversal, and
interspace-transfer functions; trigger-only helpers are not executable by
authenticated users.

This is a positive baseline, but every security-definer function still needs
a per-function review of:
- caller identity sourced from `auth.uid()`;
- workspace/activity permission checks;
- row locks and concurrency behavior;
- idempotency and replay semantics;
- allowed state transitions;
- whether every error path resets transaction-local guard flags;
- exact EXECUTE grants and whether the function is exposed through the
  Supabase Data API.

Do not expose a new function or grant EXECUTE until its caller and permission
contract is tested.

## 5. Backend RLS integration requirement

The existing Supabase auth middleware verifies a bearer token by calling
Supabase Auth `/auth/v1/user`, but it does not yet establish an RLS-aware
database request context. Merely verifying a JWT and then using a privileged
PostgreSQL connection does not automatically make `auth.uid()` resolve to
the verified user.

Before a route uses hosted tables, choose and test one of these explicit
patterns:

1. Use Supabase Data API with the original verified end-user access token so
   Postgres evaluates the request as `authenticated` with the user's JWT
   claims and RLS policies.
2. If using direct PostgreSQL/Hyperdrive, design a restricted database role
   and a transaction-scoped, server-controlled identity propagation mechanism
   that cannot be supplied or overridden by the caller. Prove that it does not
   inherit table-owner or `BYPASSRLS` privileges. Never assume setting a
   request GUC on a privileged connection is equivalent to Supabase JWT
   verification without an explicit threat model and tests.

The frontend must never receive `service_role`, a database password, or any
privileged secret.

## 6. Required next work

1. Recover and version-control the exact 31 hosted Supabase migrations.
2. Reconstruct a disposable local Supabase baseline and compare it with the
   hosted schema (tables, constraints, indexes, triggers, RLS, grants, views,
   functions).
3. Test provisioning on that local baseline, including transaction rollback
   if profile/workspace creation fails.
4. Add RLS integration tests for two users, two workspaces, and each role and
   permission boundary.
5. Test view access as `anon` and `authenticated`; remove unnecessary anon
   view grants only through a reviewed migration.
6. Select and test the backend RLS integration pattern before implementing
   authenticated Supabase repositories.
7. Keep Firebase auth and legacy repositories available until end-to-end
   parity and rollback are proven.

## 7. Current Supabase security advisor finding

The current Supabase security issue check returned one warning:

- `auth_leaked_password_protection`: leaked-password protection is disabled.
  Supabase Auth can reject compromised passwords using the Have I Been Pwned
  integration. Enable this in Auth security settings if password-based signup
  or password login is enabled. If the product intentionally uses Google OAuth
  only, document that decision and still reassess the setting before enabling
  password authentication. This setting was not changed during the audit.

No other security issue was returned by the completed security check at the
requested minimum severity. This is not a guarantee that the entire application
is secure; the check covers the platform's available advisor rules.

## 8. Current combined advisor check

The combined Supabase advisor check completed for security, performance and
health. It returned:

- The leaked-password protection warning documented above.
- 20 `unused_index` informational findings across activity memberships,
  financial accounts, overdraft settings, interspace transfers, permission
  audit logs and transactions.

Do not remove these indexes solely because the advisor currently reports zero
observed usage. The hosted schema is newly created and may not yet have a
representative production workload. Several indexes support foreign keys,
permission filters, or expected future query paths. Reassess using query plans
and representative traffic after launch; any removal must be a separately
reviewed migration with a rollback plan.

The combined check reported successful completion of the available security,
performance and health checks. It is an advisor snapshot, not an application
penetration test or proof of correctness.

## Explicit non-actions

This audit did not alter the hosted schema, RLS, grants, views, functions,
Auth users, migration history, Firebase configuration, Cloudflare resources,
or production deployment. It did not create or change any database secret.
