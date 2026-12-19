#!/usr/bin/env python3
"""CI-only multi-session test for atomic document reference allocation."""
from concurrent.futures import ThreadPoolExecutor, as_completed
import os
import re
import subprocess
import sys

WORKSPACE = "20000000-0000-4000-8000-000000000001"
COUNT = 60

def insert_one(index: int) -> str:
    sql = (
        "insert into public.transactions "
        "(workspace_id, transaction_type, transaction_date) values "
        f"('{WORKSPACE}', 'income', '2026-06-15T12:00:00Z') "
        "returning reference;"
    )
    result = subprocess.run(
        [
            "psql", "--no-psqlrc", "-X", "-q", "-A", "-t",
            "-v", "ON_ERROR_STOP=1", "-c", sql,
        ],
        check=True,
        capture_output=True,
        text=True,
        env=os.environ.copy(),
    )
    value = result.stdout.strip()
    if not re.fullmatch(r"NW-2026-\d{6}", value):
        raise RuntimeError(f"worker {index}: unexpected reference {value!r}")
    return value

def main() -> int:
    references = []
    with ThreadPoolExecutor(max_workers=20) as pool:
        futures = [pool.submit(insert_one, i) for i in range(COUNT)]
        for future in as_completed(futures):
            references.append(future.result())

    if len(references) != COUNT:
        raise RuntimeError(f"expected {COUNT} references, got {len(references)}")
    if len(set(references)) != COUNT:
        raise RuntimeError("duplicate document references detected")

    expected = {f"NW-2026-{n:06d}" for n in range(2, COUNT + 2)}
    if set(references) != expected:
        missing = sorted(expected - set(references))
        extra = sorted(set(references) - expected)
        raise RuntimeError(f"non-contiguous sequence; missing={missing}, extra={extra}")

    print(f"PASS: {COUNT} concurrent inserts received unique sequential references")
    return 0

if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(f"FAIL: {exc}", file=sys.stderr)
        raise
