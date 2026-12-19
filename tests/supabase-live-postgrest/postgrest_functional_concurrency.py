#!/usr/bin/env python3
"""Functional and concurrent financial RPC tests through local PostgREST/JWT.

CI-only: creates synthetic Auth identities and business fixtures in the
ephemeral Supabase stack. It never uses hosted project credentials.
"""
from __future__ import annotations

import concurrent.futures
import json
import os
import secrets
import string
import subprocess
import threading
import urllib.error
import urllib.parse
import urllib.request
import uuid

BASE = os.environ["SUPABASE_URL"].rstrip("/")
ANON = os.environ["SUPABASE_ANON_KEY"]
SERVICE = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
DB_URL = os.environ["SUPABASE_DB_URL"]
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
FIXTURE = os.path.join(ROOT, "tests/supabase-live-postgrest/20_seed_valid_api_fixture.sql")


def request(method: str, path: str, *, key: str, bearer: str | None = None, body=None):
    headers = {"apikey": key, "Content-Type": "application/json", "Accept": "application/json"}
    if bearer:
        headers["Authorization"] = f"Bearer {bearer}"
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(BASE + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=35) as response:
            raw = response.read().decode()
            return response.status, json.loads(raw) if raw else None
    except urllib.error.HTTPError as error:
        raw = error.read().decode()
        try:
            payload = json.loads(raw)
        except json.JSONDecodeError:
            payload = {"raw": raw}
        return error.code, payload


def rpc(name: str, args: dict, token: str):
    status, payload = request("POST", f"/rest/v1/rpc/{name}", key=ANON, bearer=token, body=args)
    if status < 200 or status >= 300:
        raise AssertionError(f"{name} failed: HTTP {status}: {payload}")
    return payload


def psql(sql: str):
    result = subprocess.run(
        ["psql", DB_URL, "--no-psqlrc", "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-c", sql],
        text=True, capture_output=True, check=False,
    )
    if result.returncode:
        raise AssertionError(f"PostgreSQL assertion failed: {result.stderr}")
    return result.stdout.strip()


def seed_fixture(actor_id: str):
    ids = {name: str(uuid.uuid4()) for name in (
        "business_workspace_id", "activity_id", "personal_account_id", "business_account_id",
        "personal_opening_id", "business_opening_id", "ordinary_transaction_id",\n        "concurrent_transaction_a_id", "concurrent_transaction_b_id",
    )}
    command = [
        "psql", DB_URL, "--no-psqlrc", "-X", "-v", "ON_ERROR_STOP=1",
        "-v", f"actor_id={actor_id}",
    ]
    for key, value in ids.items():
        command.extend(["-v", f"{key}={value}"])
    command.extend(["-f", FIXTURE])
    result = subprocess.run(command, text=True, capture_output=True, check=False)
    if result.returncode:
        raise AssertionError(f"Could not seed valid API fixture: {result.stderr}")
    return ids


def create_identity():
    email = f"postgrest-functional-{uuid.uuid4().hex}@example.invalid"
    password = "".join(secrets.choice(string.ascii_letters + string.digits + "!@#") for _ in range(40))
    status, created = request(
        "POST", "/auth/v1/admin/users", key=SERVICE, bearer=SERVICE,
        body={"email": email, "password": password, "email_confirm": True,
              "user_metadata": {"display_name": "PostgREST functional CI"}},
    )
    if status not in (200, 201) or not isinstance(created, dict) or not created.get("id"):
        raise AssertionError(f"Auth user creation failed: HTTP {status}: {created}")
    status, session = request(
        "POST", "/auth/v1/token?" + urllib.parse.urlencode({"grant_type": "password"}),
        key=ANON, body={"email": email, "password": password},
    )
    if status != 200 or not isinstance(session, dict) or not session.get("access_token"):
        raise AssertionError(f"Auth password grant failed: HTTP {status}: {session}")
    return created["id"], session["access_token"]


def concurrent_pair(fn_a, fn_b, label: str):
    barrier = threading.Barrier(2)
    def invoke(fn):
        barrier.wait(timeout=15)
        return fn()
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        futures = [pool.submit(invoke, fn_a), pool.submit(invoke, fn_b)]
        results = [future.result(timeout=60) for future in futures]
    print(f"PASS: concurrent PostgREST calls — {label}")
    return results


def main():
    actor_id, token = create_identity()
    ids = seed_fixture(actor_id)

    # Validate two opening entries and an ordinary income through real HTTP/JWT.
    for transaction_id in (ids["personal_opening_id"], ids["business_opening_id"], ids["ordinary_transaction_id"]):
        result = rpc("validate_transaction", {"target_transaction_id": transaction_id}, token)
        if not isinstance(result, dict) or result.get("status") != "validated" or not result.get("transaction_id"):
            raise AssertionError(f"validate_transaction did not validate {transaction_id}: {result}")

    validated_pair = concurrent_pair(\n        lambda: rpc("validate_transaction", {"target_transaction_id": ids["concurrent_transaction_a_id"]}, token),\n        lambda: rpc("validate_transaction", {"target_transaction_id": ids["concurrent_transaction_b_id"]}, token),\n        "two income validations on the same account",\n    )\n    if any(item.get("status") != "validated" for item in validated_pair):\n        raise AssertionError(f"Concurrent validations did not both complete: {validated_pair}")\n\n    personal = ids["personal_account_id"]
    business = ids["business_account_id"]

    # Full valid transfer lifecycle, including idempotent create/accept/reverse.
    key = "api-functional-" + uuid.uuid4().hex
    create_args = {
        "target_source_account_id": personal,
        "target_destination_account_id": business,
        "target_source_amount": 1000,
        "target_destination_amount": 1000,
        "target_exchange_rate": None,
        "target_exchange_rate_source": None,
        "target_exchange_rate_provider": None,
        "target_exchange_rate_at": None,
        "target_fee_amount": 2,
        "target_idempotency_key": key,
        "target_note": "Functional PostgREST transfer",
    }
    created = rpc("create_interspace_transfer", create_args, token)
    transfer_id = created.get("transfer_id") if isinstance(created, dict) else None
    if not transfer_id:
        raise AssertionError(f"create_interspace_transfer did not return transfer_id: {created}")
    replay = rpc("create_interspace_transfer", create_args, token)
    if replay.get("transfer_id") != transfer_id or replay.get("idempotent_replay") is not True:
        raise AssertionError(f"Create replay did not return the same transfer: {replay}")

    accepted = rpc("accept_interspace_transfer", {"target_transfer_id": transfer_id}, token)
    accepted_replay = rpc("accept_interspace_transfer", {"target_transfer_id": transfer_id}, token)
    if accepted.get("status") != "accepted" or accepted_replay.get("idempotent_replay") is not True:
        raise AssertionError(f"Accept/replay failed: {accepted}; {accepted_replay}")

    reversed_transfer = rpc("reverse_interspace_transfer", {
        "target_transfer_id": transfer_id, "target_reason": "Functional API correction"
    }, token)
    reversed_replay = rpc("reverse_interspace_transfer", {
        "target_transfer_id": transfer_id, "target_reason": "Functional API correction"
    }, token)
    if reversed_transfer.get("status") != "reversed" or reversed_replay.get("idempotent_replay") is not True:
        raise AssertionError(f"Reverse/replay failed: {reversed_transfer}; {reversed_replay}")

    ordinary = rpc("reverse_transaction", {
        "target_transaction_id": ids["ordinary_transaction_id"],
        "target_reason": "Functional ordinary API correction",
    }, token)
    ordinary_replay = rpc("reverse_transaction", {
        "target_transaction_id": ids["ordinary_transaction_id"],
        "target_reason": "Functional ordinary API correction",
    }, token)
    if not ordinary.get("transaction_id") or ordinary_replay.get("idempotent_replay") is not True:
        raise AssertionError(f"Ordinary reverse/replay failed: {ordinary}; {ordinary_replay}")

    # Opposing transfers share the same two accounts. Their create, accept and
    # paired reversal RPCs are invoked simultaneously over HTTP using a real JWT.
    forward_key = "api-race-forward-" + uuid.uuid4().hex
    backward_key = "api-race-backward-" + uuid.uuid4().hex
    def make_args(source, destination, idem):
        return {
            "target_source_account_id": source, "target_destination_account_id": destination,
            "target_source_amount": 100, "target_destination_amount": 100,
            "target_exchange_rate": None, "target_exchange_rate_source": None,
            "target_exchange_rate_provider": None, "target_exchange_rate_at": None,
            "target_fee_amount": 0, "target_idempotency_key": idem,
            "target_note": "Concurrent API lock-order test",
        }
    forward_args = make_args(personal, business, forward_key)
    backward_args = make_args(business, personal, backward_key)
    forward, backward = concurrent_pair(
        lambda: rpc("create_interspace_transfer", forward_args, token),
        lambda: rpc("create_interspace_transfer", backward_args, token),
        "opposite-direction create_interspace_transfer",
    )
    transfer_ids = [forward.get("transfer_id"), backward.get("transfer_id")]
    if not all(transfer_ids) or transfer_ids[0] == transfer_ids[1]:
        raise AssertionError(f"Opposing create calls did not create distinct transfers: {forward}; {backward}")

    accepted_pair = concurrent_pair(
        lambda: rpc("accept_interspace_transfer", {"target_transfer_id": transfer_ids[0]}, token),
        lambda: rpc("accept_interspace_transfer", {"target_transfer_id": transfer_ids[1]}, token),
        "opposite-direction accept_interspace_transfer",
    )
    if any(item.get("status") != "accepted" for item in accepted_pair):
        raise AssertionError(f"Opposing accepts did not both complete: {accepted_pair}")

    reversed_pair = concurrent_pair(
        lambda: rpc("reverse_interspace_transfer", {
            "target_transfer_id": transfer_ids[0], "target_reason": "Concurrent API reversal"
        }, token),
        lambda: rpc("reverse_interspace_transfer", {
            "target_transfer_id": transfer_ids[1], "target_reason": "Concurrent API reversal"
        }, token),
        "opposite-direction reverse_interspace_transfer",
    )
    if any(item.get("status") != "reversed" for item in reversed_pair):
        raise AssertionError(f"Opposing reversals did not both complete: {reversed_pair}")

    # Assert persisted business state and journal consistency directly in the
    # ephemeral database, after the mutations were performed through PostgREST.
    ids_sql = ",".join("'" + value + "'" for value in transfer_ids)
    checks = psql(
        "select count(*) || ':' || count(*) filter (where reversed_at is not null) "
        f"from public.interspace_transfers where id in ({ids_sql});"
    )
    if checks != "2:2":
        raise AssertionError(f"Expected two reversed transfer records, got {checks}")
    missing_refs = psql(
        f"select count(*) from public.interspace_transfers where id in ({ids_sql}) and (reference is null or reference='');"
    )
    if missing_refs != "0":
        raise AssertionError(f"Concurrent transfers missing TRF references: {missing_refs}")
    bad_legs = psql(
        "select count(*) from public.interspace_transfers t "
        "where t.id in (" + ids_sql + ") and ("
        "t.source_transaction_id is null or t.destination_transaction_id is null "
        "or t.source_reversal_transaction_id is null or t.destination_reversal_transaction_id is null);"
    )
    if bad_legs != "0":
        raise AssertionError(f"Concurrent transfers have incomplete paired journal legs: {bad_legs}")
    balances = psql(
        "select string_agg(financial_account_id::text || '=' || total::text, ',' order by financial_account_id) from ("
        "select financial_account_id, sum(amount)::numeric(18,2) as total from public.transaction_entries "
        f"where financial_account_id in ('{personal}','{business}') group by financial_account_id) s;"
    )
    expected = {personal: "50058.00", business: "50000.00"}
    actual = dict(item.split("=", 1) for item in balances.split(","))
    if actual != expected:
        raise AssertionError(f"Unexpected final ledger balances (fee remains un-reversed by current policy): {actual}; expected {expected}")

    print("PASS: valid Auth/JWT PostgREST lifecycle, idempotent replays, concurrent opposing RPCs, references, paired journal integrity and final balances")


if __name__ == "__main__":
    main()
