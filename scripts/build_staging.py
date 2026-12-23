#!/usr/bin/env python3
"""Rebuild staging.csv and its field-level provenance from cached DCD payloads.

This never edits data/cars_library.csv or data/collection/raw.  The staging CSV
uses exactly the existing library's 15 columns.
"""

from __future__ import annotations

import csv
import hashlib
import json
import sys
from pathlib import Path

from collection_common import (
    COLUMNS,
    PROVENANCE_PATH,
    REPO_ROOT,
    STAGING_PATH,
    car_by_id,
    extract_row,
    info_value,
    raw_file_for,
    read_csv,
    read_manifest,
    read_raw_json,
    sha256_file,
)


PROVENANCE_COLUMNS = [
    "candidate_id",
    "library_id",
    "dcd_series_id",
    "dcd_car_id",
    "dcd_car_name",
    "dcd_fuel_form",
    "dcd_market_time",
    "raw_file",
    "raw_sha256",
    "source_api_url",
    "mapping_note",
]

NOTE_BY_CANDIDATE = {
    "hev02": "HEV: power_kw=engine_max_power 72; system power 101 kept as evidence only",
    "hev03": "HEV: power_kw=engine_max_power 110; drive motor 135 not used in power column; DCD model year 2027",
    "hev04": "HEV: power_kw=engine_max_power 112; system power 145 kept as evidence only",
    "hev05": "HEV: power_kw=engine_max_power 112; system power 145 kept as evidence only",
    "ev01": "BEV: power_kw=energy_elect_max_power 125; battery_kwh=53.6; CLTC=451; official guide price 148388",
    "ev02": "BEV: power_kw=energy_elect_max_power 175; battery_kwh=66; CLTC=545",
    "ev03": "BEV: power_kw=energy_elect_max_power 165; battery_kwh=67.92; CLTC=610",
    "perf01": "ICE: approved replacement for unavailable Carrera S; power_kw=engine_max_power 290",
    "perf02": "ICE per user decision: DCD fuel_form=48V轻混系统; mild hybrid kept as original label here; power_kw=engine_max_power 463",
    "perf03": "ICE: DCD fuel_form=汽油; power_kw=engine_max_power 430",
    "ice01": "ICE: DCD fuel_form=汽油; power_kw=engine_max_power 134",
    "ice02": "ICE: DCD fuel_form=汽油; power_kw=engine_max_power 86",
}


def main() -> int:
    manifest = read_manifest()
    staged_rows: list[dict[str, str]] = []
    provenance_rows: list[dict[str, str]] = []
    for manifest_row in manifest:
        candidate_id = manifest_row["candidate_id"]
        if manifest_row.get("plan_status") in {"withdrawn", "已撤回", "published"}:
            continue
        if not manifest_row.get("dcd_car_id", "").strip():
            continue
        raw_path = raw_file_for(candidate_id)
        if not raw_path.exists():
            raise FileNotFoundError(
                f"{candidate_id}: missing raw payload {raw_path}; run scripts/collect_dcd.py"
            )
        payload = read_raw_json(raw_path)
        car = car_by_id(payload, manifest_row["dcd_car_id"])
        row = extract_row(manifest_row, car)
        if row["energy_type"] != manifest_row["energy_type"].strip().lower():
            raise ValueError(
                f"{candidate_id}: manifest energy {manifest_row['energy_type']!r} "
                f"does not match payload mapping {row['energy_type']!r}"
            )
        if row["year"] != manifest_row["model_year"].strip():
            raise ValueError(
                f"{candidate_id}: manifest year {manifest_row['model_year']!r} "
                f"does not match payload year {row['year']!r}"
            )
        raw_sha = sha256_file(raw_path)
        meta_path = raw_path.parent / "api_full_config.meta.json"
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        if not meta.get("ok") or meta.get("sha256") != raw_sha:
            raise ValueError(f"{candidate_id}: cached raw file does not match its success metadata")
        staged_rows.append(row)
        if candidate_id in NOTE_BY_CANDIDATE:
            mapping_note = NOTE_BY_CANDIDATE[candidate_id]
        elif row["energy_type"] == "phev":
            mapping_note = (
                f"PHEV (approved batch-02 policy): power_kw=total_electric_power {row['power_kw']}; "
                f"battery_kwh=battery_capacity {row['battery_kwh']}; "
                f"range_cltc_km=cltc_recharge_mileage {row['range_cltc_km']} (CLTC pure-electric range only)"
            )
        elif row["energy_type"] == "erev":
            mapping_note = (
                f"EREV (approved batch-02 policy): power_kw=total_electric_power {row['power_kw']} "
                f"(cross-checked with energy_elect_max_power); "
                f"battery_kwh=battery_capacity {row['battery_kwh']}; "
                f"range_cltc_km=cltc_recharge_mileage {row['range_cltc_km']} (CLTC pure-electric range only)"
            )
        else:
            mapping_note = ""
        provenance_rows.append(
            {
                "candidate_id": candidate_id,
                "library_id": row["id"],
                "dcd_series_id": manifest_row["dcd_series_id"].strip(),
                "dcd_car_id": str(car["car_id"]),
                "dcd_car_name": str(car["car_name"]),
                "dcd_fuel_form": info_value(car, "fuel_form"),
                "dcd_market_time": info_value(car, "market_time"),
                "raw_file": raw_path.relative_to(REPO_ROOT).as_posix(),
                "raw_sha256": raw_sha,
                "source_api_url": meta.get("request_url") or meta["url"],
                "mapping_note": mapping_note,
            }
        )
    if not staged_rows:
        raise RuntimeError("no active rows could be extracted from cached payloads")
    with STAGING_PATH.open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=COLUMNS, lineterminator="\n")
        writer.writeheader()
        writer.writerows(staged_rows)
    with PROVENANCE_PATH.open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=PROVENANCE_COLUMNS, lineterminator="\n")
        writer.writeheader()
        writer.writerows(provenance_rows)
    print(f"wrote {STAGING_PATH.name}: {len(staged_rows)} rows, {len(COLUMNS)} columns")
    print(f"wrote {PROVENANCE_PATH.name}: {len(provenance_rows)} rows")
    for row in staged_rows:
        energy_detail = (
            f"battery={row['battery_kwh']} range={row['range_cltc_km']}"
            if row["energy_type"] in {"bev", "phev", "erev"}
            else "battery=blank range=blank"
        )
        print(
            f"{row['id']}: {row['brand']} {row['name']} | {row['energy_type']} | "
            f"power={row['power_kw']} | {energy_detail} | price={row['price_cny']}"
        )
    return 0


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    raise SystemExit(main())
