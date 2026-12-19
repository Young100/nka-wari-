# Live RPC lock-order regression tests

These tests are CI-only and run against an ephemeral PostgreSQL 18 instance.

## What they prove

- The complete RPC hardening draft is applied to a reduced, rowtype-complete
  schema fixture; PostgreSQL compiles all five `CREATE OR REPLACE FUNCTION`
  definitions.
- The private helper locks a variable-size set of account UUIDs in ascending
  order. Duplicate UUIDs are harmless; missing account IDs fail with SQLSTATE
  `P0002`.
- `anon`, `authenticated` and `service_role` cannot execute the helper
  directly.
- Concurrent callers passing the same accounts in opposite array orders
  complete without SQLSTATE `40P01`.
- The paired-reversal lock pattern locks existing transaction rows in UUID
  order before taking ordered account locks.
- A static contract check confirms the current draft calls the helper at the
  intended sites and authorizes accepted/reversed replays before returning IDs.

## What they do not prove

The reduced fixture stubs `auth.uid()`, permission checks and document-reference
triggers. It does not reproduce the complete deployed RLS policies, financial
triggers, permission engine or all table constraints. The tests do not execute
the five RPCs end-to-end with real JWT claims, balances, reservations, postings,
idempotency collisions or rollback behavior.

A passing job therefore proves PostgreSQL compilation and the lock primitive,
not full functional parity with the live project. A complete live-schema
integration fixture and PostgREST/JWT tests remain required before staging
deployment.

Run locally with the workflow's PostgreSQL 18 service environment:

1. Apply `00_lock_order_fixture.sql`.
2. Apply `docs/architecture/live-supabase-rpc-lock-order-idempotency-v1-draft.sql`.
3. Apply `10_lock_order_smoke.sql`.
4. Run `python3 concurrency_tests.py`.
5. Run `python3 check_draft_contract.py` from the repository root.
