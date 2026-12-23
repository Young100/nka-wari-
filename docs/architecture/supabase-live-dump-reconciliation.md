# Nka Wari — live schema dump reconciliation

**Date:** 2026-12-23  
**Supabase project:** `mpsbzyiewkfanjmisogt`  
**Git branch:** `work/supabase-live-schema-contract`  
**Source artifact:** schema-only PostgreSQL dump supplied for this review  
**SHA-256:** `4380d5a3049613f632caae44b16c0308c94e83f09a0247b403b4f20cd27db616`

## Purpose and scope

This document records a read-only reconciliation between the supplied schema-only dump and the hosted Supabase catalog, and relates the resulting object inventory to the 31 migration version/name entries in the hosted migration ledger.

The dump is a snapshot of the current schema, not a copy of the historical migration sequence. It must not be represented as the original SQL source for those 31 migrations.

No production DDL, DML, Auth, Storage, or migration-history writes were performed during this review.

## Dump integrity and scope

- File size: 161,807 bytes.
- Lines: 3,515.
- SHA-256 verified against the supplied artifact: `4380d5a3049613f632caae44b16c0308c94e83f09a0247b403b4f20cd27db616`.
- Dump mode: schema-only, with `public` and `app_private` schemas.
- No table data statements (`INSERT` or `COPY`) were found.
- The dump was created with `--no-owner`; original object ownership is therefore not preserved.
- Supabase-managed dependencies such as `auth.users` and `auth.uid()` are referenced but are not recreated by this dump.

This is not a complete Supabase project backup: it does not include Auth users/configuration, Storage objects/policies, project settings, global roles, or all platform-managed objects.

## Reconciled object inventory

| Object category | Dump | Hosted catalog | Reconciliation |
|---|---:|---:|---|
| Public application tables | 11 | 11 | Match |
| Functions in `public` + `app_private` | 25 | 25 | Match |
| `SECURITY DEFINER` functions | 22 | 22 | Match |
| Views | 2 | 2 | Match |
| Trigger objects | 13 | 13 | Match |
| Trigger event rows in `information_schema` | — | 16 | Multiple-event triggers produce more than one row |
| RLS policies | 21 | 21 | Match |
| Explicit non-constraint index DDL | 59 | 59 | Match |
| Total catalog indexes | — | 73 | 59 explicit indexes + 14 constraint-backed indexes |
| RLS-enabled public tables | 11 | 11 | Match |

The dump contains 59 `ALTER TABLE ... ADD CONSTRAINT` statements; additional constraints are declared inline in table definitions. The hosted catalog reports 121 public constraints in total. The difference between the 59 separately added constraints and the catalog total is not evidence of missing objects: table-level/column-level constraints are also emitted inline by `pg_dump`.

The public tables are:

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

The two views are `account_balances` and `account_available_balances`. Both are declared with `security_invoker = true` in the dump.

## Migration ledger correlation

The hosted migration ledger contains 31 applied version/name records. The sequence is consistent with the broad functional evolution visible in the current schema:

| Ledger entries | Functional area indicated by names | Current schema evidence |
|---|---|---|
| 1–9 | Lot 1: identity, workspaces, activities, membership and permission engine hardening | `user_profiles`, `workspaces`, `workspace_members`, `business_activities`, `activity_members`, `permission_audit_logs`, permission routines and RLS |
| 10–12 | Lot 5.10.1: financial accounts and grants/index hardening | `financial_accounts`, its constraints, indexes and access controls |
| 13–18 | Lot 5.10.2: transaction ledger, opening balance uniqueness, reversals, fees and balance views | `transactions`, `transaction_entries`, balance views and ledger guard/reversal routines |
| 19–29 | Lot 5.10.3: interspace transfers, RPCs, expiry, exchange-rate provenance, reservations and overdraft policy | `interspace_transfers`, `financial_overdraft_settings`, transfer/overdraft routines, triggers and indexes |
| 30–31 | Permission and internal-transfer balance-guard fixes | Permission routines and financial guard routines/triggers |

This is a functional correlation based on migration names and current object definitions. It does **not** prove which exact DDL statement belonged to any particular historical migration. The migration ledger stores version/name metadata, not the SQL bodies.

## PostgreSQL compatibility note: `pg_attver`

The dump contains 155 column-option statements of the form `ALTER TABLE ... ALTER COLUMN ... SET (pg_attver=...)`.

A read-only query against the hosted project confirmed:

- Server build: PostgreSQL 17.12.
- `pg_attribute.attoptions` contains `pg_attver` on the hosted server.

This is not an unexplained dump corruption. PostgreSQL 17.12 includes attribute-versioning defenses for composite row types. The upstream PostgreSQL commit notes that `ALTER COLUMN ... SET (pg_attver = ...)` is intentionally ignored; it also warns that servers without this support reject such dump statements. See the [PostgreSQL 17.12 release notes](https://www.postgresql.org/docs/17/release-17-12.html) and the [upstream attribute-versioning commit discussion](https://www.postgresql.org/message-id/E1xQQFr-000000003OT-3txh%40gemulon.postgresql.org).

**Restore implication:** use PostgreSQL 17.12 with the attribute-versioning backport, or a compatible later server, for the disposable restore. Do not use an older/unpatched PostgreSQL target. The hosted version and catalog check establish compatibility on the source project, but an actual isolated restore is still required before declaring the dump executable.

## Important restoration caveats

1. Do not apply this dump directly to the live production project.
2. Do not create guessed historical migration files from the 31 names.
3. Do not insert synthetic records into `supabase_migrations.schema_migrations`.
4. A restore test must provide the Supabase-managed `auth` dependencies and required roles/extensions before restoring dependent objects.
5. Because `--no-owner` was used, object ownership and owner-dependent behavior require explicit review.
6. The 22 `SECURITY DEFINER` routines require a dedicated security review of their bodies, owner, `search_path`, ACLs, authentication checks and privilege boundaries.
7. The dump is suitable as the source for preparing a **new baseline candidate**, but only after a disposable restore and catalog-level parity checks. It is not yet a validated executable baseline.

## Recommended next steps

1. Preserve this dump unchanged as a private recovery artifact; do not commit it to this repository.
2. Build a disposable restore environment (local Supabase/PostgreSQL or an isolated Supabase development branch with cost approval).
3. Restore the dump with the necessary Supabase-managed dependencies and resolve environment-specific ownership/role requirements without changing production.
4. Compare the restored catalog against the hosted project: tables/columns, defaults, constraints, indexes, functions, function settings and ACLs, triggers, views, RLS policies, grants, schema privileges and extensions.
5. Run functional/security checks for permission RPCs, transfer lifecycle, reversals, reservations, overdraft guards and balance calculations.
6. Only after parity and tests pass, create a clearly named new baseline for future development. Keep the 31 historical ledger entries untouched and clearly label the baseline as a forward-looking replacement source, not recovered history.

## Current status

- 31 historical migration metadata entries: available.
- Exact original SQL bodies: still not recovered.
- Supplied current schema dump: integrity verified and reconciled with hosted object counts.
- `pg_attver` support on hosted PostgreSQL 17.12: verified.
- Disposable restore/parity test: not yet performed.
- Production schema/data/Auth/Storage/migration ledger: unchanged.
- Raw SQL dump: intentionally not committed to this repository.
