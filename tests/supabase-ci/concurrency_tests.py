#!/usr/bin/env python3
"""Concurrent multi-session checks for the isolated PostgreSQL 18 CI database.

This script is CI-only. It relies on the seed data created by
10_financial_rpcs_smoke.sql and never connects to an external database.
"""
from __future__ import annotations

import os
import re
import subprocess
import sys
import threading
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass

OWNER_ID = "10000000-0000-4000-8000-000000000001"
ACCOUNT_A = "30000000-0000-4000-8000-000000000001"
ACCOUNT_B = "30000000-0000-4000-8000-000000000002"
TIMESTAMP = "2026-12-19T13:00:00Z"
UUID_RE = re.compile(
    r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}",
    re.IGNORECASE,
)


@dataclass
class Result:
    returncode: int
    stdout: str
    stderr: str

    @property
    def uuid(self) -> str | None:
        matches = UUID_RE.findall(self.stdout)
        return matches[-1] if matches else None

    @property
    def sqlstate(self) -> str | None:
        matches = re.findall(r"\b([0-9A-Z]{5}):", self.stderr)
        return next((code for code in reversed(matches) if code != "ERROR"), None)


def psql(sql: str, *, actor: str | None = None) -> Result:
    command = [
        "psql", "--no-psqlrc", "--no-align", "--tuples-only",
        "--quiet", "--set", "ON_ERROR_STOP=1", "--set", "VERBOSITY=verbose",
        "--command", sql,
    ]
    if actor is not None:
        sql = (
            "SET ROLE authenticated; "
            f"SELECT set_config('request.jwt.claim.sub', '{actor}', false); "
            + sql
        )
        command[-1] = sql
    completed = subprocess.run(
        command, text=True, capture_output=True, env=os.environ.copy(), check=False
    )
    return Result(completed.returncode, completed.stdout.strip(), completed.stderr.strip())


def scalar(sql: str) -> str:
    result = psql(sql)
    if result.returncode != 0:
        raise AssertionError(f"Admin query failed: {result.stderr}")
    lines = [line.strip() for line in result.stdout.splitlines() if line.strip()]
    if not lines:
        raise AssertionError(f"Admin query returned no value: {sql}")
    return lines[-1]


def concurrent(calls: list[str]) -> list[Result]:
    """Release two independent psql processes from a common Python barrier."""
    barrier = threading.Barrier(len(calls))

    def worker(sql: str) -> Result:
        barrier.wait(timeout=10)
        return psql(sql, actor=OWNER_ID)

    with ThreadPoolExecutor(max_workers=len(calls)) as pool:
        futures = [pool.submit(worker, sql) for sql in calls]
        return [future.result(timeout=30) for future in futures]


def concurrent_admin(calls: list[str]) -> list[Result]:
    """Run concurrent provisioning calls with the CI database owner role."""
    barrier = threading.Barrier(len(calls))

    def worker(sql: str) -> Result:
        barrier.wait(timeout=10)
        return psql(sql)

    with ThreadPoolExecutor(max_workers=len(calls)) as pool:
        futures = [pool.submit(worker, sql) for sql in calls]
        return [future.result(timeout=30) for future in futures]


def rpc(sql: str) -> str:
    result = psql(sql, actor=OWNER_ID)
    if result.returncode != 0 or not result.uuid:
        raise AssertionError(f"RPC setup failed: {result.stderr or result.stdout}")
    return result.uuid


def assert_one_success_one_error(results: list[Result], expected_state: str, label: str) -> str:
    successes = [item for item in results if item.returncode == 0 and item.uuid]
    failures = [item for item in results if item.returncode != 0]
    if len(successes) != 1 or len(failures) != 1:
        details = [(r.returncode, r.stdout, r.stderr) for r in results]
        raise AssertionError(f"{label}: expected one success and one failure; got {details}")
    if failures[0].sqlstate != expected_state:
        raise AssertionError(
            f"{label}: expected SQLSTATE {expected_state}, got "
            f"{failures[0].sqlstate}: {failures[0].stderr}"
        )
    return successes[0].uuid or ""


def install_test_delay_trigger() -> None:
    # The delay makes overlap deterministic enough to exercise unique-index
    # waiting and row-lock serialization. It exists only in this disposable DB.
    sql = """
    create or replace function public.ci_delay_concurrent_journal_insert()
    returns trigger language plpgsql as $$
    begin
      if new.label like 'CI CONCURRENCY%'
         or new.label like 'Compensation: CI CONCURRENCY%' then
        perform pg_sleep(0.35);
      end if;
      return new;
    end;
    $$;
    drop trigger if exists trg_ci_delay_concurrent_journal_insert
      on public.transactions;
    create trigger trg_ci_delay_concurrent_journal_insert
      before insert on public.transactions
      for each row execute function public.ci_delay_concurrent_journal_insert();
    """
    result = psql(sql)
    if result.returncode != 0:
        raise AssertionError(f"Could not install CI-only delay trigger: {result.stderr}")


def test_same_key_same_payload() -> None:
    key = "ci-concurrent-same-payload-0001"
    call = (
        "select public.create_manual_transaction("
        f"'{ACCOUNT_A}', 'INCOME', 301, 'XOF', 'CI', "
        "'CI CONCURRENCY same payload', 'MANUAL', "
        f"'{TIMESTAMP}', '{key}');"
    )
    results = concurrent([call, call])
    if any(r.returncode != 0 for r in results):
        raise AssertionError(f"Same-payload concurrent replay failed: {results}")
    ids = [r.uuid for r in results]
    if not ids[0] or ids[0] != ids[1]:
        raise AssertionError(f"Concurrent idempotent calls returned different IDs: {ids}")
    count = scalar(
        "select count(*) from public.financial_idempotency_keys "
        f"where actor_user_id = '{OWNER_ID}' "
        f"and operation = 'MANUAL_TRANSACTION' and idempotency_key = '{key}' "
        f"and status = 'COMPLETED';"
    )
    if count != "1":
        raise AssertionError(f"Expected one completed idempotency record, found {count}")
    tx_count = scalar(
        "select count(*) from public.transactions "
        f"where id = '{ids[0]}' and label = 'CI CONCURRENCY same payload';"
    )
    if tx_count != "1":
        raise AssertionError(f"Expected one journal row for concurrent replay, found {tx_count}")
    print("PASS: same idempotency key + same payload concurrently returns one UUID")


def test_same_key_different_payload() -> None:
    key = "ci-concurrent-different-payload-0001"
    calls = [
        "select public.create_manual_transaction("
        f"'{ACCOUNT_A}', 'INCOME', 401, 'XOF', 'CI', "
        "'CI CONCURRENCY payload variant A', 'MANUAL', "
        f"'{TIMESTAMP}', '{key}');",
        "select public.create_manual_transaction("
        f"'{ACCOUNT_A}', 'INCOME', 402, 'XOF', 'CI', "
        "'CI CONCURRENCY payload variant B', 'MANUAL', "
        f"'{TIMESTAMP}', '{key}');",
    ]
    results = concurrent(calls)
    assert_one_success_one_error(results, "22023", "Different payload collision")
    count = scalar(
        "select count(*) from public.financial_idempotency_keys "
        f"where actor_user_id = '{OWNER_ID}' "
        f"and operation = 'MANUAL_TRANSACTION' and idempotency_key = '{key}' "
        f"and status = 'COMPLETED';"
    )
    if count != "1":
        raise AssertionError(f"Expected one completed collision winner, found {count}")
    tx_count = scalar(
        "select count(*) from public.transactions "
        "where label in ('CI CONCURRENCY payload variant A', "
        "'CI CONCURRENCY payload variant B');"
    )
    if tx_count != "1":
        raise AssertionError(f"Expected exactly one winning journal row, found {tx_count}")
    print("PASS: same idempotency key + different payload yields one success and SQLSTATE 22023")


def test_reverse_transfers() -> None:
    calls = [
        "select public.create_transfer("
        f"'{ACCOUNT_A}', '{ACCOUNT_B}', 51, 'XOF', "
        "'CI CONCURRENCY reverse A to B', "
        f"'{TIMESTAMP}', 'ci-concurrent-reverse-transfer-0001');",
        "select public.create_transfer("
        f"'{ACCOUNT_B}', '{ACCOUNT_A}', 52, 'XOF', "
        "'CI CONCURRENCY reverse B to A', "
        f"'{TIMESTAMP}', 'ci-concurrent-reverse-transfer-0002');",
    ]
    results = concurrent(calls)
    if any(r.returncode != 0 or not r.uuid for r in results):
        details = [(r.returncode, r.stdout, r.stderr) for r in results]
        raise AssertionError(f"Reverse transfers failed (possible deadlock): {details}")
    transfer_count = scalar(
        "select count(*) from public.transfers "
        "where label in ('CI CONCURRENCY reverse A to B', "
        "'CI CONCURRENCY reverse B to A');"
    )
    leg_count = scalar(
        "select count(*) from public.transactions tx "
        "join public.transfers tr on tr.id = tx.transfer_id "
        "where tr.label in ('CI CONCURRENCY reverse A to B', "
        "'CI CONCURRENCY reverse B to A');"
    )
    if transfer_count != "2" or leg_count != "4":
        raise AssertionError(
            f"Expected two reverse transfers/four legs; got {transfer_count}/{leg_count}"
        )
    print("PASS: reverse concurrent transfers complete without deadlock; four legs persist")


def test_competing_compensations() -> None:
    original_id = rpc(
        "select public.create_manual_transaction("
        f"'{ACCOUNT_A}', 'EXPENSE', 77, 'XOF', 'CI', "
        "'CI CONCURRENCY compensation source', 'MANUAL', "
        f"'{TIMESTAMP}', 'ci-concurrent-compensation-source-0001');"
    )
    calls = [
        "select public.compensate_transaction("
        f"'{original_id}', 'CI CONCURRENCY compensation race A', "
        "'ci-concurrent-compensation-race-0001');",
        "select public.compensate_transaction("
        f"'{original_id}', 'CI CONCURRENCY compensation race B', "
        "'ci-concurrent-compensation-race-0002');",
    ]
    results = concurrent(calls)
    assert_one_success_one_error(results, "23505", "Competing compensation")
    count = scalar(
        "select count(*) from public.transactions "
        f"where reversal_of_id = '{original_id}' and entry_kind = 'COMPENSATION';"
    )
    if count != "1":
        raise AssertionError(f"Expected exactly one compensation, found {count}")
    print("PASS: concurrent compensation attempts create exactly one reversal")




def install_transfer_failure_trigger() -> None:
    # Inject a failure on the CREDIT leg after the DEBIT leg and transfer
    # parent have been written. The RPC statement must roll all of them back.
    sql = """
    create or replace function public.ci_fail_transfer_credit()
    returns trigger language plpgsql as $$
    begin
      if new.entry_kind = 'TRANSFER'
         and new.direction = 'CREDIT'
         and new.label = 'CI CONCURRENCY rollback transfer' then
        raise exception 'CI-only injected failure on transfer CREDIT leg.'
          using errcode = '23514';
      end if;
      return new;
    end;
    $$;
    drop trigger if exists trg_ci_fail_transfer_credit on public.transactions;
    create trigger trg_ci_fail_transfer_credit
      before insert on public.transactions
      for each row execute function public.ci_fail_transfer_credit();
    """
    result = psql(sql)
    if result.returncode != 0:
        raise AssertionError(f"Could not install CI-only failure trigger: {result.stderr}")


def test_transfer_rollback() -> None:
    key = "ci-concurrent-rollback-transfer-0001"
    call = (
        "select public.create_transfer("
        f"'{ACCOUNT_A}', '{ACCOUNT_B}', 63, 'XOF', "
        "'CI CONCURRENCY rollback transfer', "
        f"'{TIMESTAMP}', '{key}');"
    )
    result = psql(call, actor=OWNER_ID)
    if result.returncode == 0 or result.sqlstate != "23514":
        raise AssertionError(
            "Injected CREDIT-leg failure did not abort the transfer as expected: "
            f"returncode={result.returncode}, SQLSTATE={result.sqlstate}, "
            f"stderr={result.stderr}"
        )

    transfer_count = scalar(
        "select count(*) from public.transfers "
        "where label = 'CI CONCURRENCY rollback transfer';"
    )
    leg_count = scalar(
        "select count(*) from public.transactions "
        "where label = 'CI CONCURRENCY rollback transfer';"
    )
    idempotency_count = scalar(
        "select count(*) from public.financial_idempotency_keys "
        f"where actor_user_id = '{OWNER_ID}' and operation = 'TRANSFER' "
        f"and idempotency_key = '{key}';"
    )
    if transfer_count != "0" or leg_count != "0" or idempotency_count != "0":
        raise AssertionError(
            "Failed transfer left partial data behind: "
            f"transfers={transfer_count}, legs={leg_count}, "
            f"idempotency_records={idempotency_count}"
        )
    print("PASS: injected second-leg failure rolls back transfer, both legs and idempotency")


def test_auth_provisioning_concurrency_and_client_denial() -> None:
    user_id = "90000000-0000-4000-8000-000000000003"
    email = "concurrent-provisioning@nka-wari.invalid"

    # Simulate an Auth identity that predates the provisioning trigger/backfill.
    # Keep trigger disable/enable in one transaction so a failed fixture cannot
    # leave the disposable CI database with provisioning disabled.
    created = psql(
        "BEGIN; "
        "ALTER TABLE auth.users DISABLE TRIGGER on_auth_user_created_provisioning; "
        "INSERT INTO auth.users (id, email, raw_user_meta_data) values ("
        f"'{user_id}', '{email}', '{{}}'::jsonb); "
        "ALTER TABLE auth.users ENABLE TRIGGER on_auth_user_created_provisioning; "
        "COMMIT;"
    )
    if created.returncode != 0:
        raise AssertionError(f"Could not create unprovisioned Auth fixture: {created.stderr}")

    for table, predicate in [
        ("profiles", f"id = '{user_id}'"),
        ("personal_spaces", f"owner_user_id = '{user_id}'"),
        ("financial_accounts", f"owner_user_id = '{user_id}' and is_system_default = true"),
    ]:
        count = scalar(f"select count(*) from public.{table} where {predicate};")
        if count != "0":
            raise AssertionError(
                f"Concurrency fixture unexpectedly has {count} pre-provisioned {table} rows."
            )

    call = (
        "select public.provision_personal_space_for_auth_user("
        f"'{user_id}', '{email}', '{{}}'::jsonb);"
    )
    results = concurrent_admin([call, call])
    if any(item.returncode != 0 for item in results):
        raise AssertionError(f"Concurrent Auth provisioning calls failed: {results}")

    for table, predicate in [
        ("profiles", f"id = '{user_id}'"),
        ("personal_spaces", f"owner_user_id = '{user_id}'"),
        (
            "financial_accounts",
            f"owner_user_id = '{user_id}' and is_system_default = true "
            "and is_archived = false and account_kind = 'CASH' and currency = 'XOF'",
        ),
    ]:
        count = scalar(f"select count(*) from public.{table} where {predicate};")
        if count != "1":
            raise AssertionError(
                f"Concurrent initial provisioning produced {count} {table} rows; expected one."
            )

    private_calls = [
        "select public.provision_personal_space_for_auth_user("
        f"'{user_id}', 'x@nka-wari.invalid', '{{}}'::jsonb);",
        "select public.handle_new_auth_user_provisioning();",
    ]
    for role in ("authenticated", "anon"):
        for statement in private_calls:
            denied = psql(f"SET ROLE {role}; {statement}")
            if denied.returncode == 0 or denied.sqlstate != "42501":
                raise AssertionError(
                    f"Expected EXECUTE denial for {role} on private provisioning function; "
                    f"got returncode={denied.returncode}, SQLSTATE={denied.sqlstate}, "
                    f"stderr={denied.stderr}"
                )
    print("PASS: concurrent provisioning is idempotent; anon/authenticated cannot execute private functions")


def main() -> int:
    install_test_delay_trigger()
    install_transfer_failure_trigger()
    test_same_key_same_payload()
    test_same_key_different_payload()
    test_reverse_transfers()
    test_competing_compensations()
    test_transfer_rollback()
    test_auth_provisioning_concurrency_and_client_denial()
    print("All PostgreSQL 18 multi-session concurrency, provisioning and rollback checks passed.")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(f"CONCURRENCY TEST FAILURE: {exc}", file=sys.stderr)
        raise
