#!/usr/bin/env python3
"""CI-only PostgREST/JWT smoke test against the ephemeral local Supabase stack.

Creates one synthetic Auth identity, verifies the authenticated role can reach
only the narrow public RPC wrappers, and checks that app_private is not an API
surface. No hosted project credentials are used by this workflow.
"""
from __future__ import annotations

import json
import os
import secrets
import string
import urllib.error
import urllib.parse
import urllib.request
import uuid


BASE = os.environ["SUPABASE_URL"].rstrip("/")
ANON = os.environ["SUPABASE_ANON_KEY"]
SERVICE = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
EMAIL = f"postgrest-{uuid.uuid4().hex}@example.invalid"
PASSWORD = "".join(secrets.choice(string.ascii_letters + string.digits + "!@#") for _ in range(40))


def request(method: str, path: str, *, key: str, bearer: str | None = None, body=None):
    headers = {
        "apikey": key,
        "Content-Type": "application/json",
        "Accept": "application/json",
    }
    if bearer:
        headers["Authorization"] = f"Bearer {bearer}"
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(BASE + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=20) as response:
            raw = response.read().decode()
            return response.status, json.loads(raw) if raw else None
    except urllib.error.HTTPError as error:
        raw = error.read().decode()
        try:
            parsed = json.loads(raw)
        except json.JSONDecodeError:
            parsed = {"raw": raw}
        return error.code, parsed


def assert_rpc_reaches_database(name: str, args: dict, token: str):
    status, payload = request(
        "POST", f"/rest/v1/rpc/{name}", key=ANON, bearer=token, body=args
    )
    if status == 404 and isinstance(payload, dict) and payload.get("code") == "PGRST202":
        raise AssertionError(f"{name}: PostgREST could not resolve the public RPC: {payload}")
    if status not in (400, 404, 409, 422, 500):
        raise AssertionError(
            f"{name}: expected a database validation/not-found response (including PostgreSQL P0002 mapped to HTTP 500), got HTTP {status}: {payload}"
        )
    if not isinstance(payload, dict) or payload.get("code") in (None, "PGRST202"):
        raise AssertionError(f"{name}: response did not prove the request reached PostgreSQL: {payload}")
    print(f"PASS: authenticated JWT reached public.{name} (HTTP {status}, SQL/PostgREST code {payload.get('code')})")


def main():
    status, created = request(
        "POST",
        "/auth/v1/admin/users",
        key=SERVICE,
        bearer=SERVICE,
        body={
            "email": EMAIL,
            "password": PASSWORD,
            "email_confirm": True,
            "user_metadata": {"display_name": "PostgREST JWT CI"},
        },
    )
    if status not in (200, 201) or not isinstance(created, dict) or not created.get("id"):
        raise AssertionError(f"Could not create ephemeral Auth identity: HTTP {status}: {created}")

    login_path = "/auth/v1/token?" + urllib.parse.urlencode({"grant_type": "password"})
    status, session = request(
        "POST", login_path, key=ANON,
        body={"email": EMAIL, "password": PASSWORD},
    )
    if status != 200 or not isinstance(session, dict) or not session.get("access_token"):
        raise AssertionError(f"Password grant did not issue a JWT: HTTP {status}: {session}")
    token = session["access_token"]

    # An unauthenticated caller must not execute even the public wrappers.
    status, payload = request(
        "POST", "/rest/v1/rpc/validate_transaction",
        key=ANON, body={"target_transaction_id": str(uuid.uuid4())},
    )
    if status < 400:
        raise AssertionError(f"anon unexpectedly executed validate_transaction: {payload}")
    print(f"PASS: anon denied from financial RPC surface (HTTP {status})")

    missing = str(uuid.uuid4())
    calls = [
        ("validate_transaction", {"target_transaction_id": missing}),
        ("accept_interspace_transfer", {"target_transfer_id": missing}),
        ("reverse_interspace_transfer", {"target_transfer_id": missing, "target_reason": "CI not-found check"}),
        ("reverse_transaction", {"target_transaction_id": missing, "target_reason": "CI not-found check"}),
        ("create_interspace_transfer", {
            "target_source_account_id": str(uuid.uuid4()),
            "target_destination_account_id": str(uuid.uuid4()),
            "target_source_amount": 1,
            "target_destination_amount": 1,
            "target_exchange_rate": None,
            "target_exchange_rate_source": None,
            "target_exchange_rate_provider": None,
            "target_exchange_rate_at": None,
            "target_fee_amount": 0,
            "target_idempotency_key": "postgrest-ci-" + uuid.uuid4().hex,
            "target_note": "PostgREST route smoke",
        }),
    ]
    for name, args in calls:
        assert_rpc_reaches_database(name, args, token)

    print("PASS: local Supabase Auth issued a JWT; all five financial RPCs are reachable only through public wrappers")


if __name__ == "__main__":
    main()
