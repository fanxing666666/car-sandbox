#!/usr/bin/env python3
"""Build a transparent, resumable batch from Dongchedi's national sales rank.

Examples (from the repository root):
    python scripts/sales_batch.py inventory
    python scripts/sales_batch.py collect
    python scripts/sales_batch.py select --write-manifest

The November 2026 Top 100 ranking is first obtained through the public
Dongchedi ranking API (see dcd_rank_t11_n100_o0_raw.json and its metadata).
This script archives that response, identifies existing library series, fetches
the public full-configuration payload for each missing series, and selects one
configuration with a documented and deterministic rule.  It never edits the
library; validation and append-only publication are separate steps.
"""

from __future__ import annotations

import argparse
import copy
import csv
import datetime as dt
import hashlib
import json
import sys
import time
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any
from urllib.parse import urlencode

import requests

from collection_common import (
    COLUMNS,
    DCD_API,
    MANIFEST_PATH,
    RAW_DCD_DIR,
    REPO_ROOT,
    extract_row,
    info_value,
    read_csv,
    read_manifest,
)
from validate_collection import validate_row_shape


RANKING_DIR = REPO_ROOT / "data" / "collection" / "rankings"
TOP100_RAW = RANKING_DIR / "dcd_rank_t11_n100_o0_raw.json"
TOP100_META = RANKING_DIR / "dcd_rank_t11_n100_o0.meta.json"
INVENTORY_PATH = RANKING_DIR / "batch03_rank_top100_inventory.csv"
SELECTION_REPORT = RANKING_DIR / "batch03_selection_report.json"
RANK_API = "https://www.dongchedi.com/motor/pc/car/rank_data"
RANK_MONTH = 202611
RANK_LABEL = "2026年11月"

# The first 15 library rows predate the DCD collection and therefore have no
# raw/dcd metadata.  These are the series that actually occur in this Top 100;
# matching is by brand + exact model, never by a substring match that could
# confuse e.g. Model 3 with Model Y or different Song variants.
LEGACY_LIBRARY_TO_SERIES = {
    "lib_model3": "3762",     # 特斯拉 Model 3 (rank 9); Model Y is a different series
    "lib_su7pro": "6187",     # 小米SU7 (rank 34)
    "lib_camry": "535",       # 丰田 凯美瑞 (rank 26)
    "lib_lavida": "393",      # 大众 朗逸 (rank 35)
    "lib_sagitar": "414",     # 大众 速腾 (rank 51)
    "lib_passat": "398",      # 大众 帕萨特 (rank 56)
    "lib_magotan": "415",     # 大众 迈腾 (rank 66)
}


def utc_now() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat()


def sha256_bytes(body: bytes) -> str:
    return hashlib.sha256(body).hexdigest()


def write_json(path: Path, value: Any) -> None:
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def rank_items(path: Path) -> list[dict[str, Any]]:
    payload = json.loads(path.read_text(encoding="utf-8"))
    if payload.get("status") != 0 or not isinstance(payload.get("data"), dict):
        raise ValueError(f"not a successful DCD ranking payload: {path}")
    return payload["data"]["list"]


def ensure_top100_metadata() -> dict[str, Any]:
    if not TOP100_RAW.exists():
        raise FileNotFoundError(TOP100_RAW)
    body = TOP100_RAW.read_bytes()
    payload = json.loads(body.decode("utf-8"))
    data = payload.get("data", {})
    items = data.get("list", [])
    months = data.get("sells_rank_month", [])
    if payload.get("status") != 0 or len(items) != 100:
        raise ValueError("the archived ranking response is not a 100-row status=0 payload")
    if not months or int(months[0]["month"]) != RANK_MONTH:
        raise ValueError(f"the archived ranking month is not {RANK_MONTH}: {months[:1]}")
    if [int(x["rank"]) for x in items] != list(range(1, 101)):
        raise ValueError("ranking rows are not a complete rank 1..100 sequence")
    if len({int(x["series_id"]) for x in items}) != 100:
        raise ValueError("ranking contains duplicate series ids")
    if not all(int(items[i]["count"]) >= int(items[i + 1]["count"]) for i in range(99)):
        raise ValueError("ranking counts are not monotonically non-increasing")
    query = urlencode({
        "aid": "1839", "app_name": "auto_web_pc", "city_name": "全国",
        "count": "100", "offset": "0", "rank_data_type": "11",
    })
    meta = {
        "source": "懂车帝全国乘用车零售销量榜（懂车帝公开排名接口返回）",
        "rank_data_type": 11,
        "month": RANK_MONTH,
        "month_label": RANK_LABEL,
        "city_name": "全国",
        "request_url": f"{RANK_API}?{query}",
        "fetched_via": "dongchedi-cli rank -t 11 -n 100 -o 0 -j",
        "retrieved_at_utc": dt.datetime.fromtimestamp(
            TOP100_RAW.stat().st_mtime, tz=dt.timezone.utc
        ).isoformat(),
        "raw_file": TOP100_RAW.name,
        "raw_bytes": len(body),
        "raw_sha256": sha256_bytes(body),
        "rows": len(items),
        "ranking_month_options": months,
        "scope": "乘用车零售量总榜；不含仅商用车/未进入该榜的车系",
        "note": "销量为榜单第三方口径；销量仅用于决定候选范围，不入车辆库字段。",
    }
    write_json(TOP100_META, meta)
    return meta


def existing_series_map() -> dict[str, list[str]]:
    header, library = read_csv(REPO_ROOT / "data" / "cars_library.csv")
    if header != COLUMNS:
        raise ValueError("library header differs from the 15-column contract")
    library_ids = {row["id"] for row in library}
    mapping: dict[str, list[str]] = defaultdict(list)
    for material in read_manifest():
        sid = material.get("dcd_series_id", "").strip()
        lid = material.get("library_id", "").strip()
        if (
            material.get("plan_status") == "published"
            and sid and lid in library_ids and lid not in mapping[sid]
        ):
            mapping[sid].append(lid)
    for lid, sid in LEGACY_LIBRARY_TO_SERIES.items():
        if lid not in library_ids:
            raise ValueError(f"legacy mapping references absent library row {lid}")
        if lid not in mapping[sid]:
            mapping[sid].append(lid)
    return dict(mapping)


def inventory() -> tuple[list[dict[str, str]], dict[str, list[str]]]:
    ensure_top100_metadata()
    items = rank_items(TOP100_RAW)
    mapping = existing_series_map()
    rows: list[dict[str, str]] = []
    for item in items:
        sid = str(item["series_id"])
        existing = sorted(mapping.get(sid, []))
        rows.append({
            "rank": str(item["rank"]),
            "series_id": sid,
            "brand": str(item["brand_name"]),
            "series_name": str(item["series_name"]),
            "sales_count": str(item["count"]),
            "dcd_price_range": str(item["price"]),
            "existing_library_ids": ";".join(existing),
            "decision": "skip_existing_series" if existing else "missing_fetch_candidate",
        })
    with INVENTORY_PATH.open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(rows[0]), lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)
    counts = Counter(row["decision"] for row in rows)
    print(f"Top100 month={RANK_MONTH}; existing_series={counts['skip_existing_series']}; missing={counts['missing_fetch_candidate']}")
    for row in rows:
        if row["decision"] == "skip_existing_series":
            print(f"SKIP rank={row['rank']} series_id={row['series_id']} {row['brand']} {row['series_name']} -> {row['existing_library_ids']}")
    return rows, mapping


def candidate_id(rank: int) -> str:
    return f"sales_r{rank:03d}"


def candidate_dir(rank: int) -> Path:
    return RAW_DCD_DIR / candidate_id(rank)


def fetch_one(session: requests.Session, series_id: str) -> tuple[bool, dict[str, Any], bytes]:
    params = {
        "series_id": series_id, "aid": "1839",
        "app_name": "auto_web_pc", "version_code": "476",
    }
    requested = utc_now()
    response = session.get(
        DCD_API, params=params,
        headers={"User-Agent": "Mozilla/5.0", "Accept": "application/json"}, timeout=35,
    )
    body = response.content
    meta: dict[str, Any] = {
        "series_id": series_id, "request_url": response.url,
        "requested_at_utc": requested, "status_code": response.status_code,
        "content_type": response.headers.get("content-type", ""),
        "bytes": len(body), "sha256": sha256_bytes(body), "ok": False,
    }
    try:
        payload = response.json()
        ok = response.status_code == 200 and payload.get("status") == 0
        cars = payload.get("data", {}).get("car_info", []) if ok else []
        meta["response_status"] = payload.get("status")
        meta["message"] = payload.get("message")
        meta["series_name"] = payload.get("data", {}).get("series_name")
        meta["cars"] = [
            {"car_id": str(car.get("car_id")), "car_year": str(car.get("car_year", "")),
             "car_name": str(car.get("car_name", "")),
             "official_price": str(car.get("official_price", ""))}
            for car in cars
        ]
        meta["ok"] = bool(ok and cars)
        if ok and not cars:
            meta["message"] = "status=0 but car_info is empty"
    except ValueError as exc:
        meta["message"] = f"response is not JSON: {exc}"
    return meta["ok"], meta, body


def collect(
    only: set[str], delay: float, refresh: bool, tail_paths: list[Path] | None = None
) -> int:
    rows, mapping = inventory()
    targets = [row for row in rows if row["decision"] == "missing_fetch_candidate"]
    seen = {row["series_id"] for row in targets}
    for path in tail_paths or []:
        for item in rank_items(path):
            sid = str(item["series_id"])
            if sid in mapping or sid in seen:
                continue
            seen.add(sid)
            targets.append({
                "rank": str(item["rank"]), "series_id": sid,
                "brand": str(item["brand_name"]), "series_name": str(item["series_name"]),
                "sales_count": str(item["count"]), "dcd_price_range": str(item["price"]),
            })
    if only:
        targets = [row for row in targets if row["series_id"] in only or row["rank"] in only]
    session = requests.Session()
    failures: list[str] = []
    calls = 0
    skipped = 0
    for row in targets:
        sid = row["series_id"]
        folder = candidate_dir(int(row["rank"]))
        raw_path = folder / "api_full_config.json"
        meta_path = folder / "api_full_config.meta.json"
        if raw_path.exists() and meta_path.exists() and not refresh:
            try:
                old = json.loads(meta_path.read_text(encoding="utf-8"))
                if old.get("ok") and old.get("sha256") == sha256_bytes(raw_path.read_bytes()):
                    skipped += 1
                    continue
            except (OSError, ValueError, json.JSONDecodeError):
                pass
        if calls:
            time.sleep(delay)
        folder.mkdir(parents=True, exist_ok=True)
        try:
            ok, meta, body = fetch_one(session, sid)
        except requests.RequestException as exc:
            failures.append(f"{sid}: {type(exc).__name__}: {exc}")
            calls += 1
            print(f"[FAIL] rank={row['rank']} series={sid} {type(exc).__name__}", flush=True)
            continue
        calls += 1
        meta = {"candidate_id": candidate_id(int(row["rank"])), **meta}
        if ok:
            raw_path.write_bytes(body)
            write_json(meta_path, meta)
            print(f"[saved] rank={row['rank']} series={sid} cars={len(meta['cars'])} bytes={len(body)}", flush=True)
        else:
            failures.append(f"{sid}: HTTP {meta.get('status_code')} {meta.get('message', '')}")
            write_json(folder / "api_full_config.last_failure.json", meta)
            print(f"[FAIL] rank={row['rank']} series={sid} {meta.get('message', '')}", flush=True)
    print(f"summary: cached={skipped} network_calls={calls} failures={len(failures)}")
    for failure in failures:
        print("  " + failure)
    return 1 if failures else 0


def validation_errors(row: dict[str, str]) -> list[dict[str, Any]]:
    errors: list[dict[str, Any]] = []
    validate_row_shape(row, 2, errors)
    return errors


def choose_trim(series_id: str, rank: int, payload: dict[str, Any]) -> tuple[dict[str, Any], dict[str, str], dict[str, str]]:
    """Select newest model year with a valid configuration, then highest guide price."""
    if payload.get("status") != 0 or not isinstance(payload.get("data"), dict):
        raise ValueError("payload is not status=0")
    cars = payload["data"].get("car_info", [])
    if not cars:
        raise ValueError("car_info is empty")
    stub = {"library_id": f"lib_dcd_{series_id}"}
    valid: list[tuple[dict[str, Any], dict[str, str], int, str]] = []
    rejected: Counter[str] = Counter()
    for car in cars:
        try:
            row = extract_row(stub, car)  # type: ignore[arg-type]
            errs = validation_errors(row)
            if errs:
                for err in errs:
                    rejected[str(err.get("code", "validation"))] += 1
                continue
            year = int(row["year"])
            valid.append((car, row, year, str(car["car_id"])))
        except (ValueError, KeyError, TypeError) as exc:
            rejected[str(exc).split(":")[0][:80]] += 1
    if not valid:
        raise ValueError(f"no valid configuration among {len(cars)} cars; {dict(rejected)}")
    newest_year = max(item[2] for item in valid)
    pool = [item for item in valid if item[2] == newest_year]
    chosen = max(pool, key=lambda item: (int(item[1]["price_cny"]), int(item[3])))
    details = {
        "rank": str(rank), "series_id": series_id,
        "total_configurations": str(len(cars)),
        "valid_configurations": str(len(valid)), "newest_valid_year": str(newest_year),
        "same_year_valid_pool": str(len(pool)),
        "rule": "newest_valid_year_then_highest_official_guide_price_then_car_id",
        "rejected_or_incomplete_configuration_issues": json.dumps(dict(rejected), ensure_ascii=False),
    }
    return chosen[0], chosen[1], details


def manifest_row_for_selection(item: dict[str, Any], chosen_car: dict[str, Any], row: dict[str, str], is_fallback: bool) -> dict[str, str]:
    rank = int(item["rank"])
    sid = str(item["series_id"])
    fuel = info_value(chosen_car, "fuel_form")
    note = (
        f"用户选择销量榜单口径：懂车帝{RANK_LABEL}全国零售量榜；"
        "新车系在最新年款的可核验配置中取指导价最高者。"
        f"DCD fuel_form={fuel}。"
    )
    if is_fallback:
        note += "Top100中某车系无可入库配置，本行来自后续名次顺延补位。"
    return {
        "candidate_id": candidate_id(rank),
        "library_id": row["id"],
        "brand": row["brand"],
        "model": str(item["series_name"]),
        "model_year": row["year"],
        "trim": str(chosen_car["car_name"]),
        "energy_type": row["energy_type"],
        "price_band_cny": str(item.get("price", item.get("dcd_price_range", ""))),
        "target_gap": (
            f"{RANK_LABEL}销量榜第{rank}名；"
            f"销量{int(item.get('count', item.get('sales_count', 0)))}辆；新增车系"
        ),
        "official_source_url": row["source_url"],
        "official_source_status": "用户确认采用懂车帝公开配置接口；非车企官网独立复核",
        "evidence_status": "selected：待 batch_03 离线与在线校验",
        "dcd_series_id": sid,
        "dcd_car_id": str(chosen_car["car_id"]),
        "plan_status": "selected",
        "notes": note,
    }


def write_manifest_rows(selected_manifest: list[dict[str, str]]) -> None:
    header, manifest = read_csv(MANIFEST_PATH)
    by_candidate = {row["candidate_id"]: row for row in manifest}
    added: list[str] = []
    for new_row in selected_manifest:
        cid = new_row["candidate_id"]
        if cid in by_candidate:
            if by_candidate[cid] != new_row:
                raise ValueError(f"manifest candidate {cid} already exists with different content")
            continue
        if any(row["library_id"] == new_row["library_id"] for row in manifest):
            raise ValueError(f"manifest already contains library id {new_row['library_id']}")
        manifest.append(new_row)
        added.append(cid)
    with MANIFEST_PATH.open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=header, lineterminator="\n")
        writer.writeheader()
        writer.writerows(manifest)
    print(f"manifest appended={len(added)} total={len(manifest)}")


def select(tail_paths: list[Path], write_manifest: bool) -> int:
    rows, mapping = inventory()
    top_missing = [row for row in rows if row["decision"] == "missing_fetch_candidate"]
    target_additions = len(top_missing)
    ranking_by_id = {row["series_id"]: row for row in rows}
    for path in tail_paths:
        for item in rank_items(path):
            sid = str(item["series_id"])
            ranking_by_id.setdefault(sid, {
                "rank": str(item["rank"]), "series_id": sid,
                "brand": str(item["brand_name"]), "series_name": str(item["series_name"]),
                "sales_count": str(item["count"]), "dcd_price_range": str(item["price"]),
            })
    selected: list[dict[str, Any]] = []
    failures: list[dict[str, Any]] = []
    diagnostics: list[dict[str, str]] = []
    # Top100 missing series first, in rank order.
    ordered = sorted(ranking_by_id.values(), key=lambda row: int(row["rank"]))
    for row in ordered:
        rank = int(row["rank"]); sid = row["series_id"]
        if ranking_by_id[sid] is not None and (rank <= 100 and mapping.get(sid)):
            continue
        if str(row.get("series_id", sid)) in mapping:
            continue
        if rank > 100:
            if len(selected) >= target_additions:
                break
        folder = candidate_dir(rank)
        raw_path = folder / "api_full_config.json"
        if not raw_path.exists():
            failures.append({"rank": rank, "series_id": sid, "series_name": row["series_name"], "reason": "raw_missing"})
            continue
        try:
            payload = json.loads(raw_path.read_text(encoding="utf-8"))
            chosen_car, selected_row, detail = choose_trim(sid, rank, payload)
        except (ValueError, KeyError, TypeError, json.JSONDecodeError) as exc:
            failures.append({"rank": rank, "series_id": sid, "series_name": row["series_name"], "reason": str(exc)[:500]})
            continue
        is_fallback = rank > 100
        manifest_row = manifest_row_for_selection(row, chosen_car, selected_row, is_fallback)
        selected.append({
            "rank": rank, "series_id": sid, "series_name": row["series_name"],
            "sales_count": int(row["sales_count"]), "fallback": is_fallback,
            "manifest": manifest_row, "row": selected_row, "selection": detail,
        })
        diagnostics.append(detail)
        if len(selected) >= target_additions:
            break
    report = {
        "generated_at_utc": utc_now(), "ranking_month": RANK_MONTH,
        "selection_policy": {
            "ranking": "懂车帝全国零售量总榜最新完整自然月（2026年11月）",
            "existing_rule": "同DCD车系ID已有已发布配置则整系跳过（包含7个首15台人工映射）",
            "new_series_rule": "最新有效年款中选指导价最高的可入库配置；平价格取car_id较大者",
            "failure_rule": "Top100内未能产出可入库配置的车系记原因；按后续名次顺延补位，不为凑数放宽校验",
        },
        "top100_total": len(rows),
        "top100_existing": sum(row["decision"] == "skip_existing_series" for row in rows),
        "top100_missing": target_additions,
        "target_additions": target_additions,
        "selected_count": len(selected),
        "fallback_count": sum(item["fallback"] for item in selected),
        "failures": failures,
        "selected": selected,
    }
    write_json(SELECTION_REPORT, report)
    print(f"target_additions={target_additions} selected={len(selected)} fallback={report['fallback_count']} failures={len(failures)}")
    for failure in failures:
        print(f"FAIL rank={failure['rank']} sid={failure['series_id']} {failure['series_name']}: {failure['reason']}")
    if write_manifest:
        if len(selected) < target_additions:
            print("not all target additions could be selected; manifest unchanged")
            return 1
        write_manifest_rows([item["manifest"] for item in selected])
    return 0 if len(selected) >= target_additions else 1


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("inventory")
    p_collect = sub.add_parser("collect")
    p_collect.add_argument("--only", default="", help="comma-separated series IDs or rank numbers")
    p_collect.add_argument("--tail-json", action="append", default=[])
    p_collect.add_argument("--delay", type=float, default=1.3)
    p_collect.add_argument("--refresh", action="store_true")
    p_select = sub.add_parser("select")
    p_select.add_argument("--tail-json", action="append", default=[])
    p_select.add_argument("--write-manifest", action="store_true")
    args = parser.parse_args()
    if args.command == "inventory":
        inventory()
        return 0
    if args.command == "collect":
        if args.delay < 1.0:
            parser.error("--delay must be >= 1.0 second")
        only = {part.strip() for part in args.only.split(",") if part.strip()}
        tails = [(RANKING_DIR / p if not Path(p).is_absolute() else Path(p)) for p in args.tail_json]
        return collect(only, args.delay, args.refresh, tails)
    tails = [(RANKING_DIR / p if not Path(p).is_absolute() else Path(p)) for p in args.tail_json]
    return select(tails, args.write_manifest)


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    raise SystemExit(main())
