# Addendum — lock-order correction for transfer reversals

Date: 2026-12-19  
Status: design correction; no live SQL applied.

## Why this correction is necessary

The first implementation plan proposed that `reverse_interspace_transfer`
pre-lock both financial accounts before locking the original transaction rows.
That order is not safe across the complete RPC graph.

`validate_transaction` locks its target transaction row first and then locks
the financial account(s). If a paired reversal locks accounts first and then
waits for an original transaction row, a concurrent validation can hold that
transaction row while waiting for the same account. This creates a transaction
row ↔ account lock cycle.

Therefore the account lock order cannot be designed in isolation. It must
respect the global order across all rows touched by the RPC call graph.

## Corrected order

For `reverse_interspace_transfer`:

1. Lock the `interspace_transfers` request row (`FOR UPDATE`) to serialize
   duplicate reversal attempts for that transfer.
2. Check actor and both-workspace reversal permissions.
3. Lock the two original transaction rows in deterministic UUID order.
4. Verify both originals are the expected validated legs.
5. Lock the two financial account rows in deterministic UUID order.
6. Create the two reversal draft transactions and call
   `validate_transaction` for each. The newly created reversal rows are owned
   by this transaction; the account locks are already held in canonical order.
7. Persist the reversal IDs and reason on the transfer row.

For `validate_transaction` on an internal transfer:

1. Lock the transaction row.
2. Validate state, permissions and transfer metadata.
3. Lock source and destination financial accounts in deterministic UUID order.
4. Re-read and validate both account rows, then write entries.

For `create_interspace_transfer` and `accept_interspace_transfer`, keep
existing request semantics, but acquire source and destination account locks
through the same UUID-ascending helper. In acceptance, the transfer request
row remains locked first, then the two account rows are locked in ascending
order, before ledger postings.

## Global lock-order review required

Before implementation, inspect every caller and trigger in the call graph for
these relations:

- `interspace_transfers`
- `transactions`
- `financial_accounts`
- `transaction_entries`

No path may acquire an account lock and then wait on an existing transaction
row if another path acquires that transaction row and then waits on the account.
Where both transaction rows and account rows are needed, transaction rows must
be locked first in deterministic UUID order, followed by account rows in
deterministic UUID order.

The transfer request row may remain first for operations on the same transfer,
provided no other path takes a lock on an existing transfer row after holding
one of its account or transaction rows. Verify that assumption against all
triggers and RPCs before shipping.

## Required concurrency regression

Add a controlled two-session test that interleaves:

- session A: lock the original transaction row, then request its account;
- session B: execute paired reversal for the transfer and request the same
  transaction/account resources.

The test must prove the production lock order cannot form a cycle. Also test
two distinct opposite-direction reversals sharing the same pair of accounts.
Capture SQLSTATE `40P01` and fail the test on any deadlock.

## Supersedes

This addendum supersedes the earlier instruction in
`live-supabase-rpc-hardening-v1-implementation-plan.md` that said the paired
reversal should lock accounts before locking the original transactions. That
sequence must not be implemented.
