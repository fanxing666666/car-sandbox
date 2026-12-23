#!/usr/bin/env python3
"""Rate-limited, resumable Dongchedi public parameter collector.

Run from repo root:
    python scripts/collect_dcd.py
    python scripts/collect_dcd.py --only ev01,hev02

Only the public JSON endpoint already verified in phase 1 is used.  Existing
successful raw snapshots are reused (resume); pass --refresh to request again.
The collector writes evidence under data/collection only and never edits the
library.  No cookies, tokens, signatures, or login-only pages are used.
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import sys
import time
from pathlib import Path

import requests

from collection_common import (
    DCD_API,
    RAW_DCD_DIR,
    RAW_DCD_DIR as RAW_ROOT,
    raw_file_for,
    read_manifest,
)


def utc_now() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat()


def fetch_one(
    session: requests.Session, series_id: str, car_id: str
) -> tuple[bool, dict, bytes]:
    params = {
        "series_id": series_id,
        "aid": "1839",
        "app_name": "auto_web_pc",
        "version_code": "476",
    }
    requested_at = utc_now()
    response = session.get(
        DCD_API,
        params=params,
        headers={"User-Agent": "Mozilla/5.0", "Accept": "application/json"},
        timeout=35,
    )
    body = response.content
    meta = {
        "series_id": series_id,
        "car_id_target": car_id,
        "request_url": response.url,
        "requested_at_utc": requested_at,
        "status_code": response.status_code,
        "content_type": response.headers.get("content-type", ""),
        "bytes": len(body),
        "sha256": hashlib.sha256(body).hexdigest(),
        "ok": False,
    }
    try:
        payload = response.json()
        ok = response.status_code == 200 and payload.get("status") == 0
        cars = payload.get("data", {}).get("car_info", []) if ok else []
        ids = {str(car.get("car_id")) for car in cars}
        target_present = str(car_id) in ids
        meta["response_status"] = payload.get("status")
        meta["message"] = payload.get("message")
        meta["series_name"] = payload.get("data", {}).get("series_name")
        meta["cars"] = [
            {
                "car_id": str(car.get("car_id")),
                "car_year": str(car.get("car_year", "")),
                "car_name": str(car.get("car_name", "")),
                "official_price": str(car.get("official_price", "")),
            }
            for car in cars
        ]
        meta["target_present"] = target_present
        meta["ok"] = bool(ok and target_present)
    except ValueError as exc:
        meta["message"] = f"response is not JSON: {exc}"
    return meta["ok"], meta, body


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--only", default="", help="comma-separated candidate_id values")
    parser.add_argument("--refresh", action="store_true", help="ignore successful cache")
    parser.add_argument(
        "--delay",
        type=float,
        default=1.3,
        help="minimum seconds between actual network requests (default 1.3)",
    )
    args = parser.parse_args()
    if args.delay < 1.0:
        parser.error("--delay must be >= 1.0 second")
    selected = {part.strip() for part in args.only.split(",") if part.strip()}
    manifest = read_manifest()
    unknown = selected.difference({row["candidate_id"] for row in manifest})
    if unknown:
        parser.error(f"unknown candidate ids: {sorted(unknown)}")

    targets = [
        row
        for row in manifest
        if row.get("plan_status") not in {"withdrawn", "已撤回", "published"}
        and row.get("dcd_series_id", "").strip()
        and row.get("dcd_car_id", "").strip()
        and (not selected or row["candidate_id"] in selected)
    ]
    session = requests.Session()
    failures: list[str] = []
    network_calls = 0
    for manifest_row in targets:
        candidate_id = manifest_row["candidate_id"]
        series_id = manifest_row["dcd_series_id"].strip()
        car_id = manifest_row["dcd_car_id"].strip()
        raw_dir = RAW_DCD_DIR / candidate_id
        raw_path = raw_file_for(candidate_id)
        meta_path = raw_dir / "api_full_config.meta.json"
        cached = False
        if raw_path.exists() and meta_path.exists() and not args.refresh:
            try:
                old_meta = json.loads(meta_path.read_text(encoding="utf-8"))
                cached = bool(old_meta.get("ok")) and old_meta.get("sha256") == hashlib.sha256(
                    raw_path.read_bytes()
                ).hexdigest()
            except (OSError, ValueError, json.JSONDecodeError):
                cached = False
        if cached:
            print(f"[cache] {candidate_id} series={series_id} target={car_id}")
            continue
        if network_calls:
            time.sleep(args.delay)
        raw_dir.mkdir(parents=True, exist_ok=True)
        try:
            ok, meta, body = fetch_one(session, series_id, car_id)
        except requests.RequestException as exc:
            failures.append(candidate_id)
            print(f"[FAIL] {candidate_id}: {type(exc).__name__}: {exc}")
            continue
        network_calls += 1
        meta = {"candidate_id": candidate_id, **meta}
        if ok:
            raw_path.write_bytes(body)
            meta_path.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
            print(
                f"[saved] {candidate_id} series={series_id} target={car_id} "
                f"bytes={len(body)} cars={len(meta.get('cars', []))}"
            )
        else:
            failures.append(candidate_id)
            # Never overwrite a valid raw snapshot with a failure response.
            bad_meta = raw_dir / "api_full_config.last_failure.json"
            bad_meta.write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
            print(f"[FAIL] {candidate_id}: HTTP {meta.get('status_code')} {meta.get('message', '')}")

    print(f"summary: targets={len(targets)} network_calls={network_calls} failures={len(failures)}")
    return 1 if failures else 0


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    raise SystemExit(main())
