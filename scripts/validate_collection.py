#!/usr/bin/env python3
"""Validate the staged vehicle batch without modifying any source data.

Offline gates (always):
  * exact existing library header, no extra cells;
  * required text fields and canonical numeric syntax;
  * conservative physical / price ranges;
  * BEV/PHEV/EREV have both battery and CLTC range; ICE/HEV leave both blank.
    For PHEV/EREV the range is CLTC pure-electric range only (batch-02 policy);
  * legal energy type, allowed seats, valid HTTP(S) source URL;
  * no duplicate id/name/source URL inside staging or against the library;
  * one provenance row per candidate, raw SHA matches both file and metadata;
  * raw DCD payload maps back to the exact staged values.

Online gates (--online):
  * the source_url responds over public HTTP(S);
  * the public DCD API still returns status=0 and the exact staged car_id,
    and re-extracting that live record equals every staged column.
No login-only page, cookie, token, or anti-bot bypass is used.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import sys
import time
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import requests

from collection_common import (
    COLUMNS,
    COLLECTION_DIR,
    COMBUSTION_ONLY_ENERGIES,
    DCD_SOURCE_RE,
    ELECTRIC_RANGE_ENERGIES,
    ENERGY_MAP,
    LIBRARY_PATH,
    MANIFEST_PATH,
    PROVENANCE_PATH,
    REPO_ROOT,
    STAGING_PATH,
    car_by_id,
    extract_row,
    info_value,
    manifest_row_for_car,
    parse_leading_number,
    parse_wan_to_yuan,
    read_csv,
    read_manifest,
)


LEGAL_ENERGY = {"bev", "phev", "erev", "hev", "ice"}
ALLOWED_SEATS = {4, 5, 6, 7}
NUMERIC_RE = re.compile(r"^(?:0|[1-9]\d*)(?:\.\d+)?$")
ID_RE = re.compile(r"^lib_[a-z0-9][a-z0-9_]*$")
INT_RANGES = {
    "year": (2015, 2030),
    "length_mm": (2000, 6500),
    "width_mm": (1400, 2400),
    "height_mm": (900, 2500),
    "wheelbase_mm": (1800, 3800),
    "seats": (min(ALLOWED_SEATS), max(ALLOWED_SEATS)),
    "price_cny": (30000, 50000000),
}
DECIMAL_RANGES = {
    "power_kw": (40, 2500),
    "battery_kwh": (15, 300),
    "range_cltc_km": (50, 2000),
}
REQUIRED_NONBEV_FIELDS = [
    "id",
    "name",
    "brand",
    "year",
    "energy_type",
    "length_mm",
    "width_mm",
    "height_mm",
    "wheelbase_mm",
    "power_kw",
    "seats",
    "price_cny",
    "source_url",
]


def issue(errors: list[dict[str, Any]], code: str, message: str, **where: Any) -> None:
    errors.append({"code": code, "message": message, **where})


def decimal_value(raw: str) -> Decimal | None:
    if not isinstance(raw, str) or not NUMERIC_RE.fullmatch(raw):
        return None
    try:
        return Decimal(raw)
    except InvalidOperation:
        return None


def normalized_name(value: str) -> str:
    return " ".join(value.split()).casefold()


def validate_row_shape(
    row: dict[str, Any], line_number: int, errors: list[dict[str, Any]]
) -> None:
    for field in COLUMNS:
        if field not in row:
            issue(errors, "missing_cell", f"missing CSV cell for {field}", row=line_number, field=field)
            continue
        value = row[field]
        if value is None:
            issue(errors, "missing_cell", f"missing CSV cell for {field}", row=line_number, field=field)
            continue
        if value != value.strip():
            issue(errors, "whitespace", f"{field} has leading/trailing whitespace", row=line_number, field=field)
    if any(issue_item.get("row") == line_number and issue_item["code"] == "missing_cell" for issue_item in errors):
        return

    for field in REQUIRED_NONBEV_FIELDS:
        if row[field] == "":
            issue(errors, "required_blank", f"{field} is required", row=line_number, field=field)
    if not ID_RE.fullmatch(row["id"]):
        issue(errors, "id_format", f"invalid id {row['id']!r}", row=line_number, field="id")
    if not row["name"] or not row["brand"]:
        issue(errors, "text_blank", "name and brand must be non-empty", row=line_number)
    energy = row["energy_type"]
    if energy not in LEGAL_ENERGY:
        issue(errors, "energy_type", f"illegal energy_type {energy!r}", row=line_number, field="energy_type")

    for field, (low, high) in INT_RANGES.items():
        raw = row[field]
        if not re.fullmatch(r"[0-9]+", raw):
            issue(errors, "type_integer", f"{field} must be an integer string, got {raw!r}", row=line_number, field=field)
            continue
        value = int(raw)
        if not low <= value <= high:
            issue(errors, "range", f"{field}={value} outside [{low}, {high}]", row=line_number, field=field)
    if row["seats"].isdigit() and int(row["seats"]) not in ALLOWED_SEATS:
        issue(errors, "seats", f"seats={row['seats']} not in {sorted(ALLOWED_SEATS)}", row=line_number, field="seats")

    for field, (low, high) in DECIMAL_RANGES.items():
        raw = row[field]
        if field in {"battery_kwh", "range_cltc_km"}:
            if energy in COMBUSTION_ONLY_ENERGIES:
                if raw != "":
                    issue(
                        errors,
                        "nonelectric_must_be_blank",
                        f"{field} must be blank for {energy}",
                        row=line_number,
                        field=field,
                    )
                continue
            if energy in ELECTRIC_RANGE_ENERGIES and raw == "":
                issue(
                    errors,
                    "electric_required",
                    f"{field} is required for {energy}",
                    row=line_number,
                    field=field,
                )
                continue
        value = decimal_value(raw)
        if value is None:
            issue(errors, "type_number", f"{field} must be a canonical number, got {raw!r}", row=line_number, field=field)
            continue
        if not Decimal(str(low)) <= value <= Decimal(str(high)):
            issue(errors, "range", f"{field}={raw} outside [{low}, {high}]", row=line_number, field=field)

    source_url = row["source_url"]
    parsed = urlparse(source_url)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        issue(errors, "source_url_format", f"not an HTTP(S) URL: {source_url!r}", row=line_number, field="source_url")
    elif parsed.hostname != "www.dongchedi.com" or not DCD_SOURCE_RE.fullmatch(source_url):
        issue(errors, "source_url_unexpected", f"batch-1 DCD source URL has unexpected shape: {source_url!r}", row=line_number, field="source_url")


def validate_offline(
    staging_path: Path, base_library_path: Path, provenance_path: Path
) -> dict[str, Any]:
    errors: list[dict[str, Any]] = []
    checks: list[str] = []
    base_header, base_rows = read_csv(base_library_path)
    if base_header != COLUMNS:
        issue(errors, "base_header_changed", f"existing library header differs from contract: {base_header}")
    header, rows = read_csv(staging_path)
    if header != COLUMNS:
        issue(errors, "header", f"staging header differs from contract: {header}")
        return {
            "errors": errors,
            "checks": ["staging_header_exact"],
            "rows": len(rows),
            "base_library_rows": len(base_rows),
            "evidences": [],
            "header": header,
        }
    checks.append("library_header_unchanged_and_staging_header_exact")
    if not rows:
        issue(errors, "empty_staging", "staging contains no rows")
    for field in COLUMNS:
        if header.count(field) > 1:
            issue(errors, "duplicate_header", f"duplicated header {field}")

    for index, row in enumerate(rows, start=2):
        validate_row_shape(row, index, errors)
        if None in row:
            issue(errors, "extra_cells", "row has extra cells beyond the 15-column header", row=index)
    checks.append("row_types_ranges_energy_and_electric_field_rules")

    for label, collection in (("staging", rows), ("library", base_rows)):
        for field in ("id", "name", "source_url"):
            seen: dict[str, int] = {}
            for index, row in enumerate(collection, start=2):
                raw = (row.get(field) or "").strip()
                key = normalized_name(raw) if field in {"name", "source_url"} else raw.casefold()
                if not key:
                    continue
                if key in seen:
                    issue(
                        errors,
                        "duplicate_in_batch",
                        f"duplicate {field} with row {seen[key]}",
                        row=index,
                        field=field,
                        collection=label,
                    )
                else:
                    seen[key] = index
    for field in ("id", "name", "source_url"):
        existing = {
            (normalized_name(row[field]) if field in {"name", "source_url"} else row[field].casefold())
            for row in base_rows
        }
        for index, row in enumerate(rows, start=2):
            key = normalized_name(row[field]) if field in {"name", "source_url"} else row[field].casefold()
            if key in existing:
                issue(errors, "duplicate_against_library", f"{field} already exists in library", row=index, field=field)
    checks.append("no_duplicate_id_name_source_within_or_against_library")

    prov_header, provenance = read_csv(provenance_path)
    expected_prov = {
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
    }
    if not expected_prov.issubset(prov_header):
        issue(errors, "provenance_header", f"provenance missing columns: {sorted(expected_prov - set(prov_header))}")
    manifest = read_manifest()
    prov_by_library: dict[str, list[dict[str, str]]] = {}
    for prov in provenance:
        prov_by_library.setdefault(prov.get("library_id", ""), []).append(prov)
    raw_evidences: list[dict[str, Any]] = []
    for index, row in enumerate(rows, start=2):
        if any(
            error.get("row") == index and error.get("code") in {"missing_cell", "extra_cells"}
            for error in errors
        ):
            continue
        evidences = prov_by_library.get(row["id"], [])
        if len(evidences) != 1:
            issue(errors, "provenance_count", f"expected exactly one provenance row, found {len(evidences)}", row=index)
            continue
        prov = evidences[0]
        raw_rel = prov["raw_file"]
        raw_path = (REPO_ROOT / raw_rel).resolve()
        try:
            raw_path.relative_to((COLLECTION_DIR / "raw" / "dcd").resolve())
        except ValueError:
            issue(errors, "raw_path_escape", f"raw_file is outside the DCD evidence directory: {raw_rel}", row=index)
            continue
        if not raw_path.is_file():
            issue(errors, "raw_missing", f"raw payload missing: {raw_rel}", row=index)
            continue
        import hashlib

        raw_sha = hashlib.sha256(raw_path.read_bytes()).hexdigest()
        if raw_sha != prov["raw_sha256"]:
            issue(errors, "raw_sha", "provenance sha256 does not match raw file", row=index)
        meta_path = raw_path.parent / "api_full_config.meta.json"
        if not meta_path.is_file():
            issue(errors, "raw_meta_missing", f"missing raw metadata: {meta_path.name}", row=index)
            continue
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        if meta.get("ok") is not True or meta.get("sha256") != raw_sha:
            issue(errors, "raw_meta", "raw metadata is not successful or its hash differs", row=index)
        payload = json.loads(raw_path.read_text(encoding="utf-8"))
        try:
            car = car_by_id(payload, prov["dcd_car_id"])
            manifest_row = manifest_row_for_car(manifest, prov["candidate_id"])
            if manifest_row.get("plan_status") in {"withdrawn", "已撤回"}:
                raise ValueError("withdrawn candidate cannot be staged")
            rebuilt = extract_row(manifest_row, car)
        except (ValueError, KeyError) as exc:
            issue(errors, "raw_lookup", str(exc), row=index)
            continue
        for field in COLUMNS:
            if row[field] != rebuilt[field]:
                issue(
                    errors,
                    "raw_value_mismatch",
                    f"{field}: staging={row[field]!r}, raw-derived={rebuilt[field]!r}",
                    row=index,
                    field=field,
                )
        if prov["dcd_car_id"] != str(car.get("car_id")) or prov["dcd_car_name"] != str(car.get("car_name")):
            issue(errors, "provenance_identity", "provenance car id/name differs from raw record", row=index)
        expected_energy = prov_energy = ENERGY_MAP.get(prov["dcd_fuel_form"])
        if prov_energy != row["energy_type"]:
            issue(errors, "energy_provenance", "DCD fuel label mapping differs from staged energy_type", row=index)
        if prov["dcd_fuel_form"] != info_value(car, "fuel_form"):
            issue(errors, "fuel_provenance", "provenance fuel_form differs from raw payload", row=index)
        if prov["dcd_market_time"] != info_value(car, "market_time"):
            issue(errors, "market_time_provenance", "provenance market_time differs from raw payload", row=index)
        try:
            raw_price = parse_wan_to_yuan(str(car["official_price"]))
            if raw_price != row["price_cny"]:
                issue(errors, "price_raw", "price differs from raw official_price", row=index, field="price_cny")
            if row["energy_type"] == "bev":
                for field, raw_key in (
                    ("power_kw", "energy_elect_max_power" if info_value(car, "energy_elect_max_power") else "total_electric_power"),
                    ("battery_kwh", "battery_capacity"),
                    ("range_cltc_km", "cltc_recharge_mileage" if info_value(car, "cltc_recharge_mileage") else "recharge_mileage"),
                ):
                    if Decimal(parse_leading_number(info_value(car, raw_key))) != Decimal(row[field]):
                        issue(errors, "raw_metric_mismatch", f"{field} differs from raw {raw_key}", row=index, field=field)
            elif row["energy_type"] in {"phev", "erev"}:
                for field, raw_key in (
                    ("power_kw", "total_electric_power"),
                    ("battery_kwh", "battery_capacity"),
                    ("range_cltc_km", "cltc_recharge_mileage"),
                ):
                    if Decimal(parse_leading_number(info_value(car, raw_key))) != Decimal(row[field]):
                        issue(errors, "raw_metric_mismatch", f"{field} differs from raw {raw_key}", row=index, field=field)
                if row["energy_type"] == "erev":
                    alt_power = info_value(car, "energy_elect_max_power")
                    if not alt_power or Decimal(parse_leading_number(alt_power)) != Decimal(row["power_kw"]):
                        issue(
                            errors,
                            "raw_metric_mismatch",
                            "EREV power_kw differs from raw energy_elect_max_power cross-check",
                            row=index,
                            field="power_kw",
                        )
            else:
                if Decimal(parse_leading_number(info_value(car, "engine_max_power"))) != Decimal(row["power_kw"]):
                    issue(errors, "raw_metric_mismatch", "power_kw differs from raw engine_max_power", row=index, field="power_kw")
        except (ValueError, InvalidOperation) as exc:
            issue(errors, "raw_numeric", f"cannot compare raw numeric evidence: {exc}", row=index)
        if not DCD_SOURCE_RE.fullmatch(row["source_url"]) or row["source_url"] != rebuilt["source_url"]:
            issue(errors, "source_id_mismatch", "source_url car_id differs from raw record", row=index, field="source_url")
        raw_evidences.append(
            {
                "row": index,
                "candidate_id": prov["candidate_id"],
                "library_id": row["id"],
                "dcd_series_id": prov["dcd_series_id"],
                "dcd_car_id": prov["dcd_car_id"],
                "raw_file": raw_rel,
                "raw_sha256": raw_sha,
                "request_url": meta.get("request_url") or meta.get("url"),
                "source_api_url": prov["source_api_url"],
            }
        )
    if len(provenance) != len(rows):
        issue(errors, "provenance_extra", f"provenance rows={len(provenance)} differs from staging rows={len(rows)}")
    checks.append("raw_sha_and_field_level_provenance")
    return {
        "errors": errors,
        "checks": checks,
        "rows": len(rows),
        "base_library_rows": len(base_rows),
        "evidences": raw_evidences,
        "header": header,
    }


def validate_online(
    offline: dict[str, Any], delay: float, timeout: float
) -> dict[str, Any]:
    errors: list[dict[str, Any]] = []
    checks: list[Any] = []
    session = requests.Session()
    headers = {"User-Agent": "Mozilla/5.0", "Accept": "text/html,application/json;q=0.9,*/*;q=0.8"}
    for index, evidence in enumerate(offline["evidences"], start=1):
        if index > 1:
            time.sleep(delay)
        source_url = next_url = ""
        try:
            row = read_csv(STAGING_PATH)[1][evidence["row"] - 2]
            source_url = row["source_url"]
            page = session.get(source_url, headers=headers, timeout=timeout, allow_redirects=True)
            page_ok = page.status_code == 200 and len(page.history) == 0
            if not page_ok:
                issue(
                    errors,
                    "online_source_url",
                    f"source_url HTTP {page.status_code}, history={[r.status_code for r in page.history]}, bytes={len(page.content)}",
                    row=evidence["row"],
                    field="source_url",
                )
            if page.url != source_url:
                issue(errors, "online_source_url_redirect", f"source_url landed at {page.url}", row=evidence["row"])
            time.sleep(delay)
            api = session.get(evidence["source_api_url"], headers={**headers, "Accept": "application/json"}, timeout=timeout)
            next_url = api.url
            payload = api.json() if api.status_code == 200 else {}
            car = car_by_id(payload, evidence["dcd_car_id"])
            rebuilt = extract_row(manifest_row_for_car(read_manifest(), evidence["candidate_id"]), car)
            if rebuilt != row:
                issue(errors, "online_value_mismatch", "live DCD record differs from the staged row", row=evidence["row"])
            checks.append(
                {
                    "library_id": row["id"],
                    "source_url_http": page.status_code,
                    "source_url_bytes": len(page.content),
                    "source_url_content_type": page.headers.get("content-type", ""),
                    "api_http": api.status_code,
                    "api_url": next_url,
                    "api_sha256": __import__("hashlib").sha256(api.content).hexdigest(),
                    "live_car_id": str(car["car_id"]),
                    "live_matches_raw_snapshot": __import__("hashlib").sha256(api.content).hexdigest() == evidence["raw_sha256"],
                    "live_matches_staged_row": rebuilt == row,
                }
            )
        except Exception as exc:
            issue(errors, "online_exception", f"{type(exc).__name__}: {exc}", row=evidence["row"], url=source_url or next_url)
    return {"errors": errors, "checks": checks}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--staging", type=Path, default=STAGING_PATH)
    parser.add_argument("--base-library", type=Path, default=LIBRARY_PATH)
    parser.add_argument("--provenance", type=Path, default=PROVENANCE_PATH)
    parser.add_argument("--online", action="store_true", help="also perform low-frequency public HTTP checks")
    parser.add_argument("--delay", type=float, default=1.3, help="seconds between live requests (minimum 1.0)")
    parser.add_argument("--timeout", type=float, default=35.0)
    parser.add_argument("--report", type=Path, default=COLLECTION_DIR / "validation_report.json")
    args = parser.parse_args()
    if args.online and args.delay < 1.0:
        parser.error("--delay must be >= 1.0 second for online checks")
    report: dict[str, Any] = {
        "checked_at_utc": dt.datetime.now(dt.timezone.utc).isoformat(),
        "staging": str(args.staging),
        "base_library": str(args.base_library),
        "online": args.online,
    }
    offline = validate_offline(args.staging.resolve(), args.base_library.resolve(), args.provenance.resolve())
    report.update(offline)
    all_errors = list(offline["errors"])
    if args.online:
        online = validate_online(offline, args.delay, args.timeout)
        report["online_checks"] = online["checks"]
        all_errors.extend(online["errors"])
        report["checks"].append("online_source_urls_and_live_api_match")
        report["live_request_delay_seconds"] = args.delay
    report["errors"] = all_errors
    report["passed"] = not all_errors
    # Keep full evidence summary out of the final persisted report's noise only if CI output is huge;
    # evidences are useful audit data, so retain them.
    report["total_errors"] = len(all_errors)
    if args.report:
        args.report.parent.mkdir(parents=True, exist_ok=True)
        args.report.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"staging rows: {report['rows']}; existing library rows: {report['base_library_rows']}")
    print("checks: " + ", ".join(report["checks"]))
    if all_errors:
        for error in all_errors[:50]:
            where = f" row={error['row']}" if "row" in error else ""
            field = f" field={error['field']}" if "field" in error else ""
            print(f"[FAIL] [{error['code']}]{where}{field}: {error['message']}")
        if len(all_errors) > 50:
            print(f"... {len(all_errors) - 50} more errors")
        print(f"RESULT: FAIL ({len(all_errors)} errors)")
        return 1
    print(f"RESULT: PASS ({report['rows']} staged rows; {len(report['checks'])} check groups; online={args.online})")
    return 0


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    raise SystemExit(main())
