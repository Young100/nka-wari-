# Hosted Supabase live schema contract

**Audit date:** 2026-12-29 (refreshed from hosted catalog)  
**Project:** `mpsbzyiewkfanjmisogt` (`eu-central-1`)  
**Scope:** read-only inspection of the hosted PostgreSQL catalog, Supabase migration history, RLS policies, triggers, views and function ACLs. This document records observed state; it is not a migration or a claim that the schema is reproducible locally. The 2026-12-29 refresh used the connected Supabase project catalog directly; no DDL or data writes were performed.

## Executive summary

The hosted database currently exposes 11 application tables in `public`, all with RLS enabled, plus two balance views. At the 2026-12-29 inspection, the catalog reported 2 workspaces, 2 financial accounts, 15 transactions and 15 transaction entries; the other seven application tables reported zero rows. There are 35 migration versions recorded by the hosted migration ledger, but the canonical SQL files for those versions are not present in the repository's Supabase migration directory. A clean local rebuild therefore cannot yet be proven.

The schema is designed around Supabase Auth UUIDs, explicit workspace membership and an append-only transaction ledger. It is not a drop-in replacement for the legacy Firebase/Drizzle model. Keep legacy routes and repositories active until route-level parity, tenant isolation and rollback are proven.

## Live object inventory

### Tables

All following tables were observed with row-level security enabled:

| Table | Principal purpose |
|---|---|
| `user_profiles` | Application profile keyed by `auth.users.id`; no email column |
| `workspaces` | Personal and business workspaces, owned by an Auth UUID |
| `workspace_members` | Workspace roles, membership status and JSON permission overrides |
| `business_activities` | Activities scoped to business workspaces |
| `activity_members` | Activity-level roles and permission overrides |
| `permission_audit_logs` | Audit trail for custom permission changes |
| `financial_accounts` | Cash, Mobile Money, bank, savings and other accounts |
| `transactions` | Financial transaction headers and lifecycle metadata, including non-null `category` and `channel` text columns |
| `transaction_entries` | Ledger postings attached to financial accounts |
| `interspace_transfers` | Transfers between workspaces/accounts, with FX, approval and reversal data |
| `financial_overdraft_settings` | Workspace/activity overdraft policy |

The hosted catalog did not report an empty database: at inspection time it reported 2 workspaces, 2 financial accounts, 15 transactions and 15 transaction entries; the other seven application tables reported zero rows. These are catalog-provided row estimates/counts at audit time, not a guarantee that data will remain unchanged.

### Views

- `account_balances`: `financial_account_id`, `workspace_id`, `activity_id`, `currency`, `balance`.
- `account_available_balances`: posted balance, reserved outgoing amount and available balance, retaining the account currency.

Both views are defined over `financial_accounts` and derive balances through functions in `app_private`. Their definitions must be preserved and reviewed as part of any schema baseline. Do not aggregate balances across different currencies.

### Important relational invariants

- `user_profiles.id` references `auth.users.id`.
- `workspaces.owner_user_id` references `auth.users.id`; workspace identity is a UUID.
- `workspace_members` has a composite primary key (`workspace_id`, `user_id`) and references both the workspace and Auth user.
- Business activities are constrained to `workspace_type = 'business'`.
- Financial accounts reference their workspace and, where present, their business activity.
- Transactions reference their workspace and financial account(s); transaction entries reference a transaction and financial account.
- Interspace transfers reference source and destination workspaces/accounts and preserve their respective currencies.

Do not infer missing legacy identifiers or translate Auth UUIDs into integer IDs by email matching.

## Authorization contract observed

RLS is enabled on all 11 application tables. Policies are scoped to the `authenticated` role and rely on helper functions in `app_private`:

- Workspace reads/membership checks use `is_workspace_member`.
- Workspace manager operations use `is_workspace_manager`.
- Activity access uses `has_activity_access`.
- Permission checks use `has_permission`.
- Financial account reads/creates/updates use the `accounts.read`, `accounts.create`, `accounts.update`, `accounts.archive` and `accounts.close` permission keys.
- Transaction creation/read/draft update use `transactions.create`, `transactions.read` and `transactions.update_draft`.
- Ledger entry reads are scoped through the parent transaction's workspace/activity permission.
- Profile select/insert/update policies bind the profile ID to `auth.uid()`.

RLS must remain authoritative for Data API requests. The backend must pass the verified end-user JWT to PostgREST; a publishable key alone does not establish the user's authorization. Never trust request-body roles, workspace ownership flags, or user-editable Auth metadata.

### Trigger behavior

Observed public-table triggers include:

- `workspaces_add_owner_membership`: inserts the owner membership after a workspace is created.
- `transaction_entries_immutable`: rejects updates/deletes to ledger entries.
- `transactions_guard_before_write` and account/transfer guard triggers: enforce lifecycle and financial invariants.
- `set_updated_at` triggers on mutable profile, workspace, membership, activity and account records.

The owner-membership trigger does **not** create a profile or personal workspace when a new Auth user registers. No `auth.users` provisioning trigger was observed in the public-table trigger inventory. The proposed provisioning design in the earlier architecture PR remains unapplied; do not assume new Auth signups are fully provisioned.

## Financial write boundaries

The hosted model separates transaction headers from ledger postings:

- A transaction header lives in `transactions`.
- Posted account movements live in `transaction_entries`.
- Validated ledger entries are immutable; corrections must use compensating/reversal operations.
- Transfers carry separate source and destination currencies and amounts, optional FX provenance, fees, idempotency and reversal metadata.
- Account balances are derived from ledger postings and reservation logic; do not maintain a client-side mutable balance as the source of truth.

Observed financial RPC/function operations include `validate_transaction`, `reverse_transaction`, `create_interspace_transfer`, `accept_interspace_transfer`, `reject_interspace_transfer`, `reverse_interspace_transfer`, `set_overdraft_policy` and `set_member_permission_overrides`. The core implementations are in the non-exposed `app_private` schema; a public wrapper exists for `set_member_permission_overrides`. Their exact signatures and ACLs must be treated as contracts and reviewed before wiring routes.

Several `app_private` functions are `SECURITY DEFINER`. Do not move them into `public`, broaden their grants, or create new definer functions as a shortcut. Any function exposed through an API schema requires an explicit authorization and EXECUTE-grant review.

## Recovery artifact located (2026-12-29)

The previously supplied schema-only dump `nka-wari-schema.sql` has now been located in the user's Library. Its integrity was rechecked: 161,807 bytes, 3,515 lines, SHA-256 `4380d5a3049613f632caae44b16c0308c94e83f09a0247b4034f20cd27db616`. It is the 2026-12-23 snapshot described in `supabase-live-dump-reconciliation.md`; it contains no application table data and is not the historical migration chain.

The four migration deltas recorded after that snapshot on 2026-12-29 have matching SQL source files in `drizzle/`:
- `20261229141015 create_personal_workspace_rpc` → `0002_create_personal_workspace_rpc.sql`
- `20261229155313 create_internal_transfer_rpc` → `0005_create_internal_transfer_rpc.sql`
- `20261229161432 internal_transfer_idempotent_replay_rls_fix` → `0006_internal_transfer_idempotent_replay.sql`
- `20261229173516 transfer_receipt_reference_codes` → `0007_transfer_receipt_reference_codes.sql`

The live catalog's current `create_internal_transfer` definition and reference-code column/index are consistent with the final `0007` source. This gives us a plausible disposable reconstruction path: restore the 2026-12-23 snapshot with Supabase-managed role/Auth stubs, replay the four later deltas, then apply the expense candidate. It still requires an actual PostgreSQL 17-compatible restore and catalog/functional parity run; that restore has not yet been performed. The dump remains in the private Library and is intentionally not committed to the repository.

## Migration reproducibility

The hosted migration ledger currently contains 35 versions, from `20261203204036` through `20261229173516`, including four 2026-12-29 migrations for personal workspace creation, internal transfers, idempotent replay/RLS and transfer receipt reference codes. Their names describe identity/workspaces, permission engine, financial accounts, ledger, interspace transfers, FX, reversals and overdraft hardening.

The repository does not yet contain the complete canonical SQL source for all 35 applied versions. Legacy SQL files under `src/db/sql` are not a substitute for the exact migration sequence that produced the hosted schema. Consequently:

1. Do not fabricate migration files from the current catalog and label them as the original history.
2. Do not run a reset or schema recreation against the hosted project.
3. Recover the original migration source from a trusted repository/backup or establish a separately reviewed baseline and prove it against a disposable local database.
4. Before any schema change, compare the reconstructed schema, policies, grants, triggers, views, functions and indexes with the hosted catalog.

## Outstanding security and operations findings

1. **Leaked password protection is disabled** in Supabase Auth. Enable it in Auth security settings after reviewing the impact on password signups; this is a dashboard configuration change and is intentionally not changed by this audit.
2. **`anon` has a SELECT grant on `account_available_balances`.** The view uses invoker security and underlying tables have RLS, so this audit does not assert a confirmed data leak. The grant is unnecessary for the intended authenticated finance workflow and should be reviewed for revocation in a separate, reviewed migration.
3. The performance advisor previously reported unused-index informational findings. Do not drop indexes solely on that basis; representative workload evidence is required.
4. No Auth profile/personal-workspace provisioning trigger was observed.
5. The full applied migration source is not reproducible from the current repository.

## Safe implementation sequence

1. Recover or formally baseline the exact hosted migration history; prove a clean local rebuild.
2. Review and resolve the two security configuration/grant findings through separately approved changes.
3. Add Auth provisioning only after the migration baseline is reproducible; ensure one personal workspace per new Auth user and rely on the existing owner-membership trigger.
4. Expand read-only repositories with integration tests for two users, multiple workspaces, inactive memberships and custom permissions.
5. Define and test ledger write contracts against the actual RPC signatures, grants, constraints and triggers.
6. Implement write repositories only through reviewed transactional RPCs/server-side orchestration; test idempotency, reversal, currency consistency and concurrent requests.
7. Switch route families behind server-side feature flags only after end-to-end parity and rollback are proven.
8. Remove Firebase only after all authentication and data flows have passed acceptance tests.

## Change log / safety boundary

The 2026-12-29 refresh performed catalog and metadata reads only. It did not change hosted tables, policies, grants, functions, triggers, Auth settings, data, secrets or deployments. It did not merge any pull request or switch any application route.
