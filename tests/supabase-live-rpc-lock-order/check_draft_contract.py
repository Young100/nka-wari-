#!/usr/bin/env python3
"""Static contract checks for the un-applied live RPC hardening draft."""
from pathlib import Path
import re

draft=Path("docs/architecture/live-supabase-rpc-lock-order-idempotency-v1-draft.sql").read_text()
def body(name,next_name=None):
    start=draft.index(f"CREATE OR REPLACE FUNCTION app_private.{name}(")
    end=draft.index(f"CREATE OR REPLACE FUNCTION app_private.{next_name}(",start) if next_name else draft.index("\ncommit;",start)
    return draft[start:end]

assert "idempotency_key is distinct from btrim(idempotency_key)" in draft
assert "alter column idempotency_key set not null" in draft
assert "revoke all on function app_private.lock_financial_accounts_in_order(uuid[])" in draft
assert "from public, anon, authenticated, service_role" in draft
assert draft.count("$function$;") == 6, "helper and five RPC definitions must be terminated as SQL statements"
for field in ["source_activity_id","destination_activity_id","exchange_rate_source",
              "exchange_rate_provider","exchange_rate_at","note"]:
    assert f"existing.{field} is distinct from" in draft, f"missing idempotency payload comparison: {field}"

create=body("create_interspace_transfer","accept_interspace_transfer")
accept=body("accept_interspace_transfer","validate_transaction")
validate=body("validate_transaction","reverse_interspace_transfer")
reverse_inter=body("reverse_interspace_transfer","reverse_transaction")
reverse_one=body("reverse_transaction")

assert create.index("lock_financial_accounts_in_order") < create.index("select * into src")
assert "normalized_idempotency_key" in create
assert "when unique_violation then" in create
assert "existing.exchange_rate_provider is distinct from target_exchange_rate_provider" in create
assert accept.index("from public.interspace_transfers where id=target_transfer_id for update") < accept.index("lock_financial_accounts_in_order")
assert "idempotent_replay',true" in accept
accepted_pos=accept.index("if tr.status='accepted'")
assert accepted_pos < accept.index("has_permission('transfers.interspace.accept'",accepted_pos)
assert create.index("select * into existing") < create.index("if src.status<>'active'")
assert "normalized_idempotency_key := nullif(btrim(target_idempotency_key), '')" in create
assert "normalized_reason := btrim(target_reason)" in reverse_inter
assert "normalized_reason := btrim(target_reason)" in reverse_one
assert validate.count("lock_financial_accounts_in_order") == 3
assert validate.index("where id = tx.reversal_of_transaction_id for update") < validate.index("lock_financial_accounts_in_order")
assert reverse_inter.index("order by tx.id") < reverse_inter.index("lock_financial_accounts_in_order")
assert reverse_inter.index("has_permission('transactions.reverse'") < reverse_inter.index("if tr.reversed_at is not null")
assert "source_reversal_transaction_id',tr.source_reversal_transaction_id" in reverse_inter
assert "reversal_reason=normalized_reason" in reverse_inter
assert "existing_reversal.correction_reason is distinct from normalized_reason" in reverse_one
assert "idempotent_replay',true" in reverse_one
assert "fee_reversed',false" in reverse_inter

for name,fn in [("create",create),("accept",accept),("validate",validate),("reverse_inter",reverse_inter),("reverse_one",reverse_one)]:
    assert not re.search(r"financial_accounts\s+where[^;]*for update",fn,re.I), f"{name}: direct account FOR UPDATE bypasses helper"

print("PASS: live RPC draft static lock-order/idempotency contract")
