# Supabase migration source recovery report

**Date:** 2026-12-20  
**Project:** `mpsbzyiewkfanjmisogt`  
**Purpose:** recover the exact SQL bodies corresponding to the 31 migration versions already recorded by the hosted Supabase project.

## Result

**The exact original SQL bodies were not recoverable from the connected sources inspected.** No files have been fabricated or added under `supabase/migrations`.

This is an important distinction: the hosted migration ledger proves that these versions were recorded as applied, but the ledger contains version/name metadata, not the SQL text that was executed.

## Exact migration ledger inventory

The following 31 version/name pairs were read from the hosted `supabase_migrations.schema_migrations` history:

| # | Version | Migration name | Original SQL body |
|---:|---|---|---|
| 1 | `20261203204036` | `lot_1_identity_workspaces_activities` | Not recovered |
| 2 | `20261203204053` | `lot_1_membership_fk_indexes` | Not recovered |
| 3 | `20261203212123` | `fix_suspended_workspace_activity_access` | Not recovered |
| 4 | `20261203213028` | `block_suspended_workspace_access` | Not recovered |
| 5 | `20261203214050` | `create_permission_engine` | Not recovered |
| 6 | `20261203214407` | `secure_custom_permission_updates` | Not recovered |
| 7 | `20261203214428` | `include_payments_permission` | Not recovered |
| 8 | `20261203214533` | `harden_permission_rpc_and_audit_indexes` | Not recovered |
| 9 | `20261203214600` | `align_accountant_payment_default` | Not recovered |
| 10 | `20261203225602` | `lot_5_10_1_financial_accounts` | Not recovered |
| 11 | `20261203225612` | `lot_5_10_1_financial_accounts_fk_indexes` | Not recovered |
| 12 | `20261203225623` | `harden_financial_accounts_table_grants` | Not recovered |
| 13 | `20261203230758` | `lot_5_10_2_transaction_ledger_core` | Not recovered |
| 14 | `20261203230821` | `lot_5_10_2_opening_balance_uniqueness` | Not recovered |
| 15 | `20261203230916` | `lot_5_10_2_reversal_and_fk_indexes` | Not recovered |
| 16 | `20261203231017` | `lot_5_10_2_fee_posting_and_balance_view` | Not recovered |
| 17 | `20261203231043` | `lot_5_10_2_harden_reversal_permissions` | Not recovered |
| 18 | `20261203231129` | `lot_5_10_2_secure_account_balance_view` | Not recovered |
| 19 | `20261203232912` | `lot_5_10_3_interspace_transfer_schema_and_permissions` | Not recovered |
| 20 | `20261203232932` | `lot_5_10_3_interspace_transfer_rpcs_balances_and_expiry` | Not recovered |
| 21 | `20261203232944` | `lot_5_10_3_interspace_transfer_fk_indexes` | Not recovered |
| 22 | `20261203232958` | `lot_5_10_3_response_actor_semantics` | Not recovered |
| 23 | `20261203233014` | `lot_5_10_3_pending_reservations_and_paired_reversal_guard` | Not recovered |
| 24 | `20261203233032` | `lot_5_10_3_exchange_rate_provenance_for_all_transfers` | Not recovered |
| 25 | `20261203233049` | `lot_5_10_3_atomic_interspace_transfer_reversal` | Not recovered |
| 26 | `20261203233101` | `lot_5_10_3_secure_available_balance_reservations` | Not recovered |
| 27 | `20261203233411` | `lot_5_10_3_configurable_overdraft_policy` | Not recovered |
| 28 | `20261203233425` | `lot_5_10_3_overdraft_policy_upsert_and_trigger_order` | Not recovered |
| 29 | `20261203233448` | `lot_5_10_3_overdraft_reservation_hardening` | Not recovered |
| 30 | `20261203234716` | `fix_interspace_transfer_initiator_permissions` | Not recovered |
| 31 | `20261203234802` | `fix_internal_transfer_balance_guard_permissions` | Not recovered |

## Recovery sources inspected

1. **Hosted migration ledger:** all 31 version/name pairs are available. The migration history does not store the SQL bodies.
2. **GitHub repository branches:** inspected the Supabase design, migration-map, auth-provisioning and independent review branches. None contains a canonical `supabase/migrations/` directory with these 31 files.
3. **Existing SQL design drafts:** `supabase-core-ddl-v2-draft.sql`, `supabase-core-ddl-v3-draft.sql`, `supabase-auth-provisioning-v1-draft.sql` and `supabase-financial-rpcs-v1-draft.sql` are explicitly marked as drafts. They describe an earlier model (`profiles`, `personal_spaces`, `business_spaces`, mono-currency `transfers`) that differs materially from the live hosted model (`user_profiles`, `workspaces`, `interspace_transfers`). They are not the executed migration sources and must not be copied into the migration history.
4. **Prior project conversations:** retrieved summaries confirm that migrations in Lots 5.10.1 and 5.10.2 were reported as applied and Lot 5.10.3 was discussed/applied in stages, but the retrieved conversation records do not contain verbatim SQL bodies.
5. **Hosted logs for the migration window:** a read-only log query for 2026-12-03 returned no records, so the original SQL statements could not be recovered from retained logs.

## What must not be done

- Do not generate 31 guessed SQL files from migration names.
- Do not rename the old DDL/RPC drafts as applied migrations.
- Do not insert synthetic rows into `supabase_migrations.schema_migrations`.
- Do not reset, repair, or modify the hosted production project to make its history appear reproducible.
- Do not treat a current-schema snapshot as if it were the historical migration sequence.

## Safe next recovery path

There are two distinct artifacts, and they must not be conflated:

### A. Historical migration source recovery

Recover the original working directory, CI artifact, backup, shell history, SQL editor script export, or local Supabase CLI project used on 2026-12-03. If the original authoring environment still exists, export the exact SQL files with their original version prefixes and compare their checksums and effects against the hosted catalog before committing them.

### B. New reproducible baseline if historical source is irretrievably lost

If the original source cannot be recovered, create a **new, clearly labelled baseline** from a read-only schema dump of the current hosted database. This baseline is not a reconstruction of the 31 historical files. It must be created on a separate branch, tested against a disposable local PostgreSQL/Supabase instance, and checked for parity across tables, constraints, indexes, policies, grants, triggers, views, functions, extensions and schemas. Only after that validation should it become the forward migration starting point.

A baseline must not be pushed/applied to the existing hosted production database. The 31 existing history rows remain historical metadata and must not be rewritten.

## Current status

- Exact historical SQL: **not recovered**.
- Current schema and migration metadata: **inspected read-only**.
- GitHub documentation: this report only; no historical SQL files fabricated.
- Hosted Supabase changes: **none**.
- Data changes, Auth changes, deployments, route cutover and Firebase removal: **none**.


## Read-only live schema inventory (2026-12-20)

A second, read-only catalog inspection was performed against the hosted project after confirming that application tables and data remain present. No DDL, DML, Auth, Storage, or migration-history writes were issued.

### Public application schema

| Object | Count | Result |
|---|---:|---|
| Tables | 11 | All 11 have RLS enabled |
| Views | 2 | `account_balances`, `account_available_balances` |
| RLS policies | 21 | Definitions and predicates were enumerated |
| Trigger functions attached to public tables | 13 | Trigger names, timing, events and called functions were enumerated |
| Indexes | 73 | Index definitions were enumerated |

The 11 public tables are:

- `user_profiles`
- `workspaces`
- `workspace_members`
- `business_activities`
- `activity_members`
- `permission_audit_logs`
- `financial_accounts`
- `financial_overdraft_settings`
- `transactions`
- `transaction_entries`
- `interspace_transfers`

### Private routines

The `app_private` schema contains 24 functions. 22 are marked `SECURITY DEFINER`; this makes preserving their exact definitions, ownership, grants and safe execution context essential. The public schema also exposes a wrapper function named `set_member_permission_overrides`.

The views depend on private balance-calculation routines. A future baseline must therefore restore the private schema and its routines before creating dependent views and policies.

### TypeScript contract

The generated public-schema TypeScript contract is present at `src/types/supabase-database.ts` in this branch. It is a client typing artifact, **not** a SQL schema dump: it does not recreate tables, constraints, indexes, RLS policies, triggers, grants or private routines.

### Baseline status and remaining work

This inventory is a verified catalog-level snapshot, not yet an executable baseline. In particular, it does not yet constitute a complete, tested reconstruction of:

- table DDL, defaults, identity/generated properties, comments and all constraints;
- function bodies plus ownership, grants, configuration and dependency ordering;
- exact trigger DDL and trigger enablement state;
- view options, grants and dependencies;
- schema/role grants, extension setup and any project-specific objects outside `public` and `app_private`.

The next safe step is to obtain a full schema-only dump (for example, via the Supabase CLI `db dump` against the linked project) or to continue extracting and validating catalog definitions. The resulting artifact must be restored into a disposable local database and compared against this hosted inventory before it is called a baseline.

**No hosted schema, application data, Auth users, Storage objects, or migration ledger entries were changed by this inventory.**
