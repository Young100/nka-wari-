#!/usr/bin/env python3
"""CI-only concurrency regression for deterministic transaction/account lock order."""
from __future__ import annotations
import os
import subprocess
import sys
import threading
from concurrent.futures import ThreadPoolExecutor

A="30000000-0000-4000-8000-000000000001"
B="30000000-0000-4000-8000-000000000002"
C="30000000-0000-4000-8000-000000000003"
D="30000000-0000-4000-8000-000000000004"
T1="40000000-0000-4000-8000-000000000001"
T2="40000000-0000-4000-8000-000000000002"
T3="40000000-0000-4000-8000-000000000003"
T4="40000000-0000-4000-8000-000000000004"

def run(sql: str):
    cmd=["psql","--no-psqlrc","-X","-q","-A","-t","-v","ON_ERROR_STOP=1",
         "-v","VERBOSITY=verbose","-c",sql]
    return subprocess.run(cmd,text=True,capture_output=True,env=os.environ.copy(),check=False)

def concurrent_calls(calls: list[str]):
    barrier=threading.Barrier(len(calls))
    def worker(sql):
        barrier.wait(timeout=10)
        return run(sql)
    with ThreadPoolExecutor(max_workers=len(calls)) as pool:
        return list(pool.map(worker,calls))

def race(calls: list[str], label: str):
    results=concurrent_calls(calls)
    failed=[(r.returncode,r.stdout,r.stderr) for r in results if r.returncode!=0]
    if failed:
        if any("40P01" in item[2] for item in failed):
            raise AssertionError(f"{label}: deadlock detected (SQLSTATE 40P01): {failed}")
        raise AssertionError(f"{label}: concurrent lock operation failed: {failed}")
    print(f"PASS: {label}")

def test_concurrent_create_same_payload_replay():
    actor="10000000-0000-4000-8000-000000000001"
    key="ci-concurrent-same-payload"
    call=(
      f"select set_config('request.jwt.claim.sub','{actor}',false); "
      f"select app_private.create_interspace_transfer('{A}','{C}',29,29,null,null,null,null,0,'{key}','same payload')->>'transfer_id';"
    )
    results=concurrent_calls([call,call])
    if any(r.returncode!=0 for r in results):
        raise AssertionError(f"same-payload concurrent create failed: {[(r.returncode,r.stdout,r.stderr) for r in results]}")
    ids=[r.stdout.strip().splitlines()[-1] for r in results]
    if not ids[0] or ids[0]!=ids[1]:
        raise AssertionError(f"same-payload concurrent calls returned different IDs: {ids}")
    count=run(
      "select count(*) from public.interspace_transfers "
      f"where source_workspace_id='20000000-0000-4000-8000-000000000001' "
      f"and idempotency_key='{key}';"
    )
    if count.returncode!=0 or count.stdout.strip()!="1":
        raise AssertionError(f"expected one transfer after same-payload replay: {count.stdout} {count.stderr}")
    print("PASS: concurrent create with same key/payload returns one transfer ID")

def test_concurrent_create_idempotency_collision():
    actor="10000000-0000-4000-8000-000000000001"
    key="ci-concurrent-collision"
    calls=[
      f"select set_config('request.jwt.claim.sub','{actor}',false); "
      f"select app_private.create_interspace_transfer('{A}','{C}',31,31,null,null,null,null,0,'{key}','race A')->>'transfer_id';",
      f"select set_config('request.jwt.claim.sub','{actor}',false); "
      f"select app_private.create_interspace_transfer('{B}','{D}',32,32,null,null,null,null,0,'{key}','race B')->>'transfer_id';",
    ]
    results=concurrent_calls(calls)
    successes=[r for r in results if r.returncode==0]
    failures=[r for r in results if r.returncode!=0]
    if len(successes)!=1 or len(failures)!=1:
        raise AssertionError(f"same-key different-payload race expected one winner: {[(r.returncode,r.stdout,r.stderr) for r in results]}")
    if "23505" not in failures[0].stderr:
        raise AssertionError(f"expected idempotency payload conflict SQLSTATE 23505: {failures[0].stderr}")
    count=run(
      "select count(*) from public.interspace_transfers "
      f"where source_workspace_id='20000000-0000-4000-8000-000000000001' "
      f"and idempotency_key='{key}';"
    )
    if count.returncode!=0 or count.stdout.strip()!="1":
        raise AssertionError(f"expected exactly one persisted transfer for collision key: {count.stdout} {count.stderr}")
    print("PASS: concurrent create with same key/different payload persists exactly one transfer")

def main():
    test_concurrent_create_same_payload_replay()
    test_concurrent_create_idempotency_collision()

    # Same two accounts requested in opposite input order. The helper must sort.
    race([
      f"begin; select app_private.lock_financial_accounts_in_order(array['{A}','{B}']::uuid[]); select pg_sleep(0.25); commit;",
      f"begin; select app_private.lock_financial_accounts_in_order(array['{B}','{A}']::uuid[]); select pg_sleep(0.25); commit;",
    ],"opposite-direction account lock requests")

    # Paired reversal pattern: original transaction rows are locked first in
    # UUID order, then the full account set is locked in UUID order.
    race([
      f"begin; select id from public.transactions where id=any(array['{T1}','{T2}']::uuid[]) order by id for update; select app_private.lock_financial_accounts_in_order(array['{A}','{B}','{C}']::uuid[]); select pg_sleep(0.25); commit;",
      f"begin; select id from public.transactions where id=any(array['{T2}','{T1}']::uuid[]) order by id for update; select app_private.lock_financial_accounts_in_order(array['{C}','{B}','{A}']::uuid[]); select pg_sleep(0.25); commit;",
    ],"paired reversal transaction-then-account lock order")

    # Distinct transaction rows sharing overlapping accounts; account lock
    # order remains canonical even though callers request different arrays.
    race([
      f"begin; select id from public.transactions where id='{T3}' for update; select app_private.lock_financial_accounts_in_order(array['{A}','{B}']::uuid[]); select pg_sleep(0.25); commit;",
      f"begin; select id from public.transactions where id='{T4}' for update; select app_private.lock_financial_accounts_in_order(array['{B}','{A}']::uuid[]); select pg_sleep(0.25); commit;",
    ],"distinct transaction rows sharing accounts")

    return 0

if __name__=="__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(f"FAIL: {exc}",file=sys.stderr)
        raise
