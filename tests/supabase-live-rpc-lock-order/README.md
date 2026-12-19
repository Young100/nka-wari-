# Live RPC lock-order regression tests

These tests are CI-only and run against an ephemeral PostgreSQL 18 instance.

## What they prove

- The private helper locks a variable-size set of account UUIDs in ascending order.
- Duplicate UUIDs are harmless; missing account IDs fail with SQLSTATE `P0002`.
- `anon`, `authenticated` and `service_role` cannot execute the helper directly.
- Concurrent callers passing the same accounts in opposite array orders complete
  without SQLSTATE `40P01`.
- The prescribed paired-reversal pattern locks existing transaction rows in
  UUID order before taking the ordered account locks.
- A static contract check confirms the current draft calls the helper at the
  intended sites and returns persisted results for accepted/reversed replays.

## What they do not prove

The fixture is intentionally reduced. It does not recreate all deployed
policies, triggers, helper functions or the five complete RPCs. Therefore a
passing job is not an integration test of the full migration draft and does not
prove GoTrue/PostgREST/JWT behavior. That remains a required gate before any
staging deployment.

Run locally with the workflow's PostgreSQL 18 service environment:

1. Apply `00_lock_order_fixture.sql`.
2. Apply `10_lock_order_smoke.sql`.
3. Run `python3 concurrency_tests.py`.
4. Run `python3 check_draft_contract.py` from the repository root.
