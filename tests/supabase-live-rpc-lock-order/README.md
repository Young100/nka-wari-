# Live RPC lock-order regression tests

These tests are CI-only and run against an ephemeral PostgreSQL 18 instance.

## What they prove

- The complete RPC hardening draft applies to a reduced, rowtype-complete
  schema fixture; PostgreSQL compiles all five `CREATE OR REPLACE FUNCTION`
  definitions.
- The private helper locks a variable-size set of account UUIDs in ascending
  order. Duplicate UUIDs are harmless; missing account IDs fail with SQLSTATE
  `P0002`.
- `anon`, `authenticated` and `service_role` cannot execute the helper
  directly.
- Runtime smoke tests exercise interspace transfer creation, acceptance,
  paired reversal, ordinary reversal and internal-transfer validation.
- Replayed create/accept/reverse calls return the original persisted IDs;
  incompatible payloads or reversal reasons return a conflict.
- Concurrent create calls using one idempotency key and disjoint account pairs
  persist exactly one transfer and reject the conflicting payload.
- Concurrent callers passing account UUID arrays in opposite orders complete
  without SQLSTATE `40P01`.
- A static contract check verifies the intended lock-order integration points.

## What they do not prove

The reduced fixture stubs `auth.uid()`, permission checks and document-reference
triggers. It does not reproduce the deployed RLS policies, financial guard
triggers, full permission engine, overdraft reservations or all table
constraints. The tests do not run through real GoTrue/PostgREST JWT claims or
prove balance correctness under every production policy.

A passing job is meaningful PostgreSQL functional/concurrency coverage, but it
is not a substitute for a final integration test against a staging clone of the
complete live schema. Staging deployment remains a separate approval gate.

Run locally with the workflow's PostgreSQL 18 service environment:

1. Apply `00_lock_order_fixture.sql`.
2. Apply `docs/architecture/live-supabase-rpc-lock-order-idempotency-v1-draft.sql`.
3. Apply `10_lock_order_smoke.sql`.
4. Run `python3 concurrency_tests.py`.
5. Run `python3 check_draft_contract.py` from the repository root.
