# Supabase data-layer mapping: legacy Express schema to hosted schema

## Status

Read-only architecture audit, 2026-12-20. This is a mapping proposal, not an
implementation or migration. No hosted database objects were changed.

## Executive finding

The current Express/Drizzle data model is not structurally compatible with the
hosted Supabase schema. The mismatch is broader than the identity key:

- Legacy ownership is centered on integer `users.id` and Firebase `users.uid`.
- Hosted ownership is centered on Supabase Auth UUIDs, `user_profiles`,
  `workspaces`, and `workspace_members`.
- Legacy financial transactions are represented as a single row containing
  account, direction, amount, and kind.
- Hosted transactions are a transaction header plus one or more
  `transaction_entries` that reference financial accounts.
- Legacy transfers use a mono-currency `transfers` master row and linked
  transaction rows. Hosted `interspace_transfers` has source/destination
  workspaces, accounts, currencies, exchange-rate and approval/reversal
  fields.

Therefore, swapping the auth middleware or changing integer IDs to UUIDs is
not a safe migration. Implement a separate Supabase repository/data-access
layer and preserve the current Firebase/legacy repositories until parity is
proven.

## Verified schema comparison

| Concern | Current legacy Drizzle model | Hosted Supabase model |
|---|---|---|
| User identity | `users.id` serial integer; `users.uid` text (Firebase subject); email and full_name stored in users | `auth.users.id` UUID; `user_profiles.id` UUID FK; profile has display_name but no email |
| Personal space | `personal_spaces` integer row linked to user | `workspaces` UUID row with `type='personal'` and `owner_user_id` |
| Business space | `business_spaces` integer row | `workspaces` UUID row with `type='business'` |
| Membership | Owner relationship implicit in legacy user_id | Explicit `workspace_members(workspace_id,user_id,role,status,permission_overrides)` |
| Activities | `activities` integer row linked to business_space_id | `business_activities` UUID row linked to workspace_id and workspace_type |
| Financial accounts | Integer IDs, `user_id`, space type/scope IDs, account_kind, is_archived | UUID IDs, workspace/activity IDs, account_type, status, created_by, close metadata |
| Transaction header | One `transactions` row stores account_id, direction, entry_kind, amount, category, label, status and references | `transactions` header stores workspace, type, status, amount, currency, financial_account_id, destination_account_id, approval and reversal metadata |
| Ledger postings | No separate posting table in the inspected Drizzle model | `transaction_entries` rows reference transaction_id and financial_account_id, with amount, currency, entry_role and reversal_of_entry_id |
| Transfers | `transfers` master row, mono-currency, with transfer_group_id and two linked transaction entries | `interspace_transfers` includes source/destination workspaces, accounts, amounts/currencies, FX, approvals, idempotency and reversal references |

## Required repository boundaries

### 1. Identity and authorization

- Treat the verified Supabase Auth UUID as the canonical principal ID.
- Resolve workspace access through `workspace_members`; do not accept a
  workspace ID, role, owner flag, or permission override from the request body
  or user-editable Auth metadata.
- Require active membership and the specific permission for every workspace
  operation. Ownership alone must not be inferred from a client claim.
- Keep the email sourced from the verified Auth user/session, not
  `user_profiles`.
- Do not convert UUIDs to legacy integer user IDs, including by email lookup.

### 2. Workspace and activity repositories

- Resolve personal and business spaces from `workspaces`, filtered by
  authenticated membership and workspace type.
- Resolve activities from `business_activities` by workspace ID and type.
- Preserve separate personal/business DTOs at the application boundary if
  that keeps the current UI stable; map both to the hosted workspace model
  internally.
- Personal workspace creation belongs to Auth provisioning, not the ordinary
  user-facing create-space endpoint. The endpoint should retrieve the existing
  personal workspace and must not create a second one.

### 3. Account repository

- Use UUID account IDs and verify the account belongs to an accessible
  workspace before read or mutation.
- Map legacy account kinds and archive state explicitly to hosted
  `account_type` and `status`; do not assume enum values are identical.
- Use the hosted account balance views/RPCs after auditing their security and
  currency semantics. Never sum balances across currencies.
- Keep account closure separate from destructive deletion.

### 4. Ledger repository

- Treat `transactions` as the business transaction header and
  `transaction_entries` as ledger postings.
- Route all writes through reviewed database functions/RPCs or server-side
  transactional services that enforce balanced postings, currency
  consistency, idempotency, and immutable validated entries.
- Do not implement transaction creation as a direct insert from the browser.
- Reversal/correction must create compensating entries and preserve original
  rows.
- Verify how opening balances are represented before mapping the legacy
  `OPENING_BALANCE` entry kind.

### 5. Transfers

- Do not map legacy `transfers` directly to
  `interspace_transfers` without confirming whether same-workspace transfers
  are supported by the hosted model and how each case posts ledger entries.
- Preserve atomicity and idempotency across the transfer request, source and
  destination transaction headers, and ledger entries.
- Validate FX rate, source/destination amounts, fees, and currencies
  independently. Never silently collapse cross-currency transfers into a
  mono-currency legacy transfer.

## Safe implementation sequence

1. Freeze and document the live schema contract, including constraints,
   indexes, RLS policies, views and RPC/function definitions.
2. Define provider-neutral domain IDs as UUID strings at the repository
   boundary; keep legacy adapters isolated.
3. Implement read-only Supabase repositories for profile, workspace,
   membership, activities and accounts.
4. Add integration tests using two users and multiple workspaces to prove
   tenant isolation and permission enforcement.
5. Audit and implement ledger RPC/service contracts before any financial
   write route is switched.
6. Implement transfers only after transaction-entry invariants and FX rules
   are verified.
7. Switch one route family at a time behind an explicit server-side feature
   flag; keep Firebase routes available for rollback until end-to-end parity.
8. Remove Firebase only after all authenticated flows, data access, tests and
   operational rollback procedures are validated.

## Explicitly out of scope

- No data backfill or identity linking.
- No schema changes, RLS policy changes, RPC creation, or production SQL.
- No frontend Supabase login activation.
- No API route cutover from Firebase.
- No Firebase Auth or Firestore deletion.
- No deployment or secret configuration.
