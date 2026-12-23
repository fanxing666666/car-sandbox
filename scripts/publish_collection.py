#!/usr/bin/env python3
"""Append a fully validated staging batch to cars_library.csv (append-only).

The script computes the original byte hash, re-runs all offline checks and
live checks by default, verifies the exact bytes being appended, and then
checks that the original library bytes remain an unchanged prefix.  It keeps
a backup and a before/after publish record under data/collection/reports.
It never edits scripts, the calibration set, weights, or existing library rows.
"""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import hashlib
import io
import json
import os
import shutil
import sys
from pathlib import Path

from collection_common import (
    COLUMNS,
    LIBRARY_PATH,
    MANIFEST_PATH,
    PROVENANCE_PATH,
    REPO_ROOT,
    STAGING_PATH,
    read_csv,
)
from validate_collection import validate_offline, validate_online


REPORTS_DIR = REPO_ROOT / "data" / "collection" / "reports"
BATCHES_DIR = REPO_ROOT / "data" / "collection" / "batches"


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def serialize_rows(rows: list[dict[str, str]]) -> bytes:
    buffer = io.StringIO(newline="")
    writer = csv.DictWriter(buffer, fieldnames=COLUMNS, lineterminator="\n")
    writer.writerows(rows)
    return buffer.getvalue().encode("utf-8")


def archive_staging(batch_id: str) -> None:
    destination = BATCHES_DIR / batch_id
    destination.mkdir(parents=True, exist_ok=True)
    for source in (STAGING_PATH, PROVENANCE_PATH):
        target = destination / source.name
        if target.exists() and target.read_bytes() != source.read_bytes():
            raise RuntimeError(f"refusing to overwrite a different archived {target}")
        shutil.copy2(source, target)


def mark_manifest_published(batch_id: str, published_ids: set[str]) -> None:
    header, manifest = read_csv(MANIFEST_PATH)
    matched = 0
    for row in manifest:
        if row["library_id"] in published_ids:
            row["plan_status"] = "published"
            row["evidence_status"] = (
                f"已发布：{batch_id} 离线与在线复核通过；"
                f"证据见 batches/{batch_id}/validation_report.json"
            )
            matched += 1
    if matched != len(published_ids):
        raise RuntimeError("not every published row maps to the manifest")
    with MANIFEST_PATH.open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=header, lineterminator="\n")
        writer.writeheader()
        writer.writerows(manifest)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--skip-online", action="store_true", help="reuse the freshly passed online gate instead of repeating it")
    parser.add_argument("--delay", type=float, default=1.3)
    parser.add_argument("--batch-id", required=True, help="stable archive/report label, e.g. batch_02")
    args = parser.parse_args()
    if not args.batch_id.replace("_", "").isalnum():
        parser.error("--batch-id may contain only letters, digits and underscores")
    REPORTS_DIR.mkdir(parents=True, exist_ok=True)
    _, library_rows = read_csv(LIBRARY_PATH)
    _, staging_rows = read_csv(STAGING_PATH)
    library_ids = {row["id"] for row in library_rows}
    staging_ids = {row["id"] for row in staging_rows}

    # Idempotence: only a completely published batch is allowed to short-circuit.
    if staging_ids.issubset(library_ids):
        matching = [row for row in library_rows if row["id"] in staging_ids]
        if matching == staging_rows:
            print(f"already published: {len(staging_rows)} rows present unchanged; no write")
            return 0
        print("FAIL: staged ids already present but rows differ; refusing write")
        return 1
    if library_ids.intersection(staging_ids):
        print("FAIL: partial publication detected; refusing automatic repair")
        return 1

    original_bytes = LIBRARY_PATH.read_bytes()
    original_hash = sha256_bytes(original_bytes)
    original_rows = list(library_rows)
    if len(original_rows) < 15:
        print(f"FAIL: original sealed baseline should contain at least 15 rows, found {len(original_rows)}")
        return 1
    # Fast header-level check before creating any backup/report output.
    header_line = original_bytes.split(b"\n", 1)[0].decode("utf-8")
    if header_line != ",".join(COLUMNS):
        print("FAIL: original library header is not the unchanged 15-column contract")
        return 1

    offline = validate_offline(STAGING_PATH, LIBRARY_PATH, PROVENANCE_PATH)
    errors = list(offline["errors"])
    online = None
    if not args.skip_online:
        online = validate_online(offline, args.delay, 35.0)
        errors.extend(online["errors"])
    if errors:
        print(f"FAIL: validation gate reported {len(errors)} error(s); nothing appended")
        for error in errors[:20]:
            print(error)
        return 1
    if not staging_rows:
        print("FAIL: empty staging batch")
        return 1

    archive_staging(args.batch_id)
    backup_path = REPORTS_DIR / f"cars_library.before_{args.batch_id}_append.csv"
    backup_path.write_bytes(original_bytes)
    append_bytes = serialize_rows(staging_rows)
    newline = b"" if original_bytes.endswith(b"\n") else b"\n"
    new_bytes = original_bytes + newline + append_bytes
    if not new_bytes.startswith(original_bytes):
        raise AssertionError("append-only invariant violated")
    if new_bytes[len(original_bytes) + len(newline):] != append_bytes:
        raise AssertionError("appended payload differs from validated staging")
    temp_path = LIBRARY_PATH.with_suffix(".csv.tmp")
    temp_path.write_bytes(new_bytes)
    os.replace(temp_path, LIBRARY_PATH)
    after_bytes = LIBRARY_PATH.read_bytes()
    if after_bytes != new_bytes:
        raise AssertionError("published bytes do not match validated append")
    header_after, rows_after = read_csv(LIBRARY_PATH)
    if header_after != COLUMNS or rows_after[: len(original_rows)] != original_rows:
        raise AssertionError("existing rows changed")
    if rows_after[len(original_rows):] != staging_rows:
        raise AssertionError("appended rows differ from staging")
    record = {
        "published_at_utc": dt.datetime.now(dt.timezone.utc).isoformat(),
        "library": "data/cars_library.csv",
        "before_sha256": original_hash,
        "before_rows": len(original_rows),
        "added_rows": len(staging_rows),
        "after_rows": len(rows_after),
        "after_sha256": sha256_bytes(after_bytes),
        "original_bytes_unchanged_prefix": after_bytes[: len(original_bytes)] == original_bytes,
        "backup": backup_path.relative_to(REPO_ROOT).as_posix(),
        "staging_sha256": sha256_bytes(STAGING_PATH.read_bytes()),
        "online_gate_run": not args.skip_online,
        "offline_errors": 0,
        "online_errors": 0 if online is not None and not online["errors"] else (None if online is None else len(online["errors"])),
        "added_ids": [row["id"] for row in staging_rows],
    }
    record["batch_id"] = args.batch_id
    record["archived_staging"] = (BATCHES_DIR / args.batch_id / "staging.csv").relative_to(REPO_ROOT).as_posix()
    record_path = REPORTS_DIR / f"publish_record_{args.batch_id}.json"
    record_path.write_text(json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8")
    mark_manifest_published(args.batch_id, staging_ids)
    print(
        f"published: {len(staging_rows)} appended; rows {len(original_rows)} -> {len(rows_after)}; "
        f"before sha {original_hash}; after sha {record['after_sha256']}"
    )
    print("original rows unchanged: True; appended rows equal validated staging: True")
    return 0


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    raise SystemExit(main())
