"""Shared, side-effect-free helpers for the staged vehicle collection.

The library schema is owned by docs/ARCH.md section 3.7.2.  This module only
maps public Dongchedi parameter payloads into that existing 15-column schema;
it does not change the schema or any existing library row.
"""

from __future__ import annotations

import csv
import hashlib
import json
import re
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any


REPO_ROOT = Path(__file__).resolve().parents[1]
COLLECTION_DIR = REPO_ROOT / "data" / "collection"
MANIFEST_PATH = COLLECTION_DIR / "manifest.csv"
STAGING_PATH = COLLECTION_DIR / "staging.csv"
PROVENANCE_PATH = COLLECTION_DIR / "staging_provenance.csv"
RAW_DCD_DIR = COLLECTION_DIR / "raw" / "dcd"
LIBRARY_PATH = REPO_ROOT / "data" / "cars_library.csv"

COLUMNS = [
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
    "battery_kwh",
    "range_cltc_km",
    "seats",
    "price_cny",
    "source_url",
]

# Only five values are legal in the existing contract.  DCD's 48V mild hybrid
# label is deliberately mapped to ice per the user's batch-1 decision; the
# original label is kept in staging_provenance.csv and in manifest notes.
ENERGY_MAP = {
    "纯电动": "bev",
    "油电混合": "hev",
    "插电式混合动力": "phev",
    "增程式": "erev",
    "汽油": "ice",
    "48V轻混系统": "ice",
}

ELECTRIC_RANGE_ENERGIES = {"bev", "phev", "erev"}
COMBUSTION_ONLY_ENERGIES = {"ice", "hev"}

DCD_API = "https://www.dongchedi.com/motor/pc/car/get_full_config_info"
DCD_PAGE_TEMPLATE = "https://www.dongchedi.com/auto/params-carIds-{car_id}"
DCD_SOURCE_RE = re.compile(r"^https://www\.dongchedi\.com/auto/params-carIds-(\d+)$")


def read_csv(path: Path) -> tuple[list[str], list[dict[str, str]]]:
    with path.open("r", encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        return list(reader.fieldnames or []), list(reader)


def read_manifest() -> list[dict[str, str]]:
    header, rows = read_csv(MANIFEST_PATH)
    required = {
        "candidate_id",
        "library_id",
        "brand",
        "model",
        "model_year",
        "trim",
        "energy_type",
        "dcd_series_id",
        "dcd_car_id",
        "plan_status",
    }
    missing = required.difference(header)
    if missing:
        raise ValueError(f"manifest missing columns: {sorted(missing)}")
    return rows


def raw_file_for(candidate_id: str) -> Path:
    return RAW_DCD_DIR / candidate_id / "api_full_config.json"


def read_raw_json(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def info_value(car: dict[str, Any], key: str) -> str:
    """Return only the displayed raw value, never infer a missing value."""

    item = car.get("info", {}).get(key)
    if not isinstance(item, dict):
        return ""
    value = item.get("value", "")
    return "" if value is None else str(value).strip()


def parse_wan_to_yuan(value: str) -> str:
    text = value.strip()
    if not text.endswith("万"):
        raise ValueError(f"unexpected official_price unit: {value!r}")
    try:
        amount = Decimal(text[:-1]) * Decimal("10000")
    except InvalidOperation as exc:
        raise ValueError(f"unexpected official_price: {value!r}") from exc
    if amount != amount.to_integral_value():
        raise ValueError(f"official_price is not an integer yuan amount: {value!r}")
    return str(int(amount))


def parse_leading_number(value: str) -> str:
    match = re.match(r"^\s*(\d+(?:\.\d+)?)", value)
    if not match:
        raise ValueError(f"no numeric value: {value!r}")
    # The upstream field is the published value; no unit conversion is done.
    return match.group(1)


def display_name(car: dict[str, Any]) -> str:
    brand = str(car["brand_name"]).strip()
    series = str(car["series_name"]).strip()
    prefix = series if brand.lower() in series.lower() else f"{brand} {series}"
    return f"{prefix} {car['car_year']}款 {car['car_name']}"


def extract_row(manifest_row: dict[str, str], car: dict[str, Any]) -> dict[str, str]:
    """Map one exact DCD car record to the unchanged library columns."""

    fuel_form = info_value(car, "fuel_form")
    if fuel_form not in ENERGY_MAP:
        raise ValueError(f"unmapped DCD fuel_form: {fuel_form!r}")
    energy = ENERGY_MAP[fuel_form]
    if energy == "bev":
        power_raw = info_value(car, "energy_elect_max_power")
        if not power_raw:
            power_raw = info_value(car, "total_electric_power")
    elif energy in {"phev", "erev"}:
        # User-approved batch-02 definition: use the total drive-motor power,
        # never the engine's power and never a hand-made engine+motor sum.
        power_raw = info_value(car, "total_electric_power")
        if not power_raw:
            raise ValueError(f"{energy}: missing total_electric_power")
        if energy == "erev":
            alternative = info_value(car, "energy_elect_max_power")
            if alternative and Decimal(parse_leading_number(alternative)) != Decimal(
                parse_leading_number(power_raw)
            ):
                raise ValueError(
                    "erev: total_electric_power and energy_elect_max_power disagree"
                )
    else:
        # HEV/ICE: the engine's own rated power is the agreed power_kw
        # definition.  For example, the Corolla's system power 101 kW is
        # evidence, not the 72 kW engine value put into the library.
        power_raw = info_value(car, "engine_max_power")
    power = parse_leading_number(power_raw)
    row = {
        "id": manifest_row["library_id"].strip(),
        "name": display_name(car),
        "brand": str(car["brand_name"]).strip(),
        "year": str(car["car_year"]).strip(),
        "energy_type": energy,
        "length_mm": info_value(car, "length"),
        "width_mm": info_value(car, "width"),
        "height_mm": info_value(car, "height"),
        "wheelbase_mm": info_value(car, "wheelbase"),
        "power_kw": power,
        "battery_kwh": "",
        "range_cltc_km": "",
        "seats": info_value(car, "seat_count"),
        "price_cny": parse_wan_to_yuan(str(car["official_price"])),
        "source_url": DCD_PAGE_TEMPLATE.format(car_id=car["car_id"]),
    }
    if energy == "bev":
        # Both fields below must come from the same exact configuration.
        row["battery_kwh"] = parse_leading_number(info_value(car, "battery_capacity"))
        row["range_cltc_km"] = parse_leading_number(
            info_value(car, "cltc_recharge_mileage")
            or info_value(car, "recharge_mileage")
        )
    elif energy in {"phev", "erev"}:
        # User-approved batch-02 policy: battery capacity plus CLTC *pure
        # electric* range only.  Never fall back to a combined or WLTC range.
        if not info_value(car, "cltc_recharge_mileage"):
            raise ValueError(f"{energy}: missing cltc_recharge_mileage")
        row["battery_kwh"] = parse_leading_number(info_value(car, "battery_capacity"))
        row["range_cltc_km"] = parse_leading_number(
            info_value(car, "cltc_recharge_mileage")
        )
    # HEV and ICE leave both electric-only columns blank.
    return row


def car_by_id(payload: dict[str, Any], car_id: str) -> dict[str, Any]:
    if payload.get("status") != 0 or not isinstance(payload.get("data"), dict):
        raise ValueError("DCD payload is not a successful status=0 response")
    matches = [
        car
        for car in payload["data"].get("car_info", [])
        if str(car.get("car_id")) == str(car_id)
    ]
    if len(matches) != 1:
        raise ValueError(f"expected exactly one car_id={car_id}, found {len(matches)}")
    return matches[0]


def manifest_row_for_car(manifest_rows: list[dict[str, str]], candidate_id: str) -> dict[str, str]:
    matches = [row for row in manifest_rows if row.get("candidate_id") == candidate_id]
    if len(matches) != 1:
        raise ValueError(f"expected one manifest row for {candidate_id!r}, found {len(matches)}")
    return matches[0]
