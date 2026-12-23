#!/usr/bin/env python3
"""Negative-case tests for the staged vehicle gate (stdlib unittest only)."""

from __future__ import annotations

import csv
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

from collection_common import COLUMNS, COLLECTION_DIR, REPO_ROOT
from validate_collection import validate_offline


BATCH_ONE = COLLECTION_DIR / "batches" / "batch_01"
BATCH_ONE_STAGING = BATCH_ONE / "staging.csv"
BATCH_ONE_PROVENANCE = BATCH_ONE / "staging_provenance.csv"
BATCH_ONE_BASE = BATCH_ONE / "cars_library_before.csv"


def read_rows(path: Path) -> tuple[list[str], list[dict[str, str]]]:
    with path.open("r", encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        return list(reader.fieldnames or []), list(reader)


class VehicleGateTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.tmp_context = tempfile.TemporaryDirectory()
        cls.tmp = Path(cls.tmp_context.name)
        cls.base_copy = cls.tmp / "cars_library_before.csv"
        shutil.copyfile(BATCH_ONE_BASE, cls.base_copy)

    @classmethod
    def tearDownClass(cls) -> None:
        cls.tmp_context.cleanup()

    def mutate_rows(self, mutate, header: list[str] | None = None) -> set[str]:
        header, rows = read_rows(BATCH_ONE_STAGING)
        mutate(rows)
        path = self.tmp / f"{self._testMethodName}.csv"
        with path.open("w", encoding="utf-8-sig", newline="") as handle:
            writer = csv.DictWriter(handle, fieldnames=header or COLUMNS, lineterminator="\n", extrasaction="ignore")
            writer.writeheader()
            writer.writerows(rows)
        result = validate_offline(path, self.base_copy, BATCH_ONE_PROVENANCE)
        return {error["code"] for error in result["errors"]}

    def test_original_batch_passes(self) -> None:
        result = validate_offline(BATCH_ONE_STAGING, self.base_copy, BATCH_ONE_PROVENANCE)
        self.assertEqual(result["errors"], [])
        self.assertEqual(result["rows"], 12)
        self.assertEqual(result["base_library_rows"], 15)

    def test_wrong_header_is_rejected(self) -> None:
        header, rows = read_rows(BATCH_ONE_STAGING)
        path = self.tmp / "wrong-header.csv"
        with path.open("w", encoding="utf-8-sig", newline="") as handle:
            writer = csv.DictWriter(handle, fieldnames=[field for field in COLUMNS if field != "source_url"], lineterminator="\n", extrasaction="ignore")
            writer.writeheader()
            writer.writerows(rows)
        codes = {e["code"] for e in validate_offline(path, self.base_copy, BATCH_ONE_PROVENANCE)["errors"]}
        self.assertIn("header", codes)

    def test_non_numeric_dimension_is_rejected(self) -> None:
        self.assertIn("type_integer", self.mutate_rows(lambda rows: rows[0].update(length_mm="abc")))

    def test_out_of_range_dimension_is_rejected(self) -> None:
        self.assertIn("range", self.mutate_rows(lambda rows: rows[0].update(length_mm="1000")))

    def test_bev_missing_battery_is_rejected(self) -> None:
        def mutate(rows):
            row = next(row for row in rows if row["energy_type"] == "bev")
            row["battery_kwh"] = ""
        self.assertIn("electric_required", self.mutate_rows(mutate))

    def test_bev_missing_range_is_rejected(self) -> None:
        def mutate(rows):
            row = next(row for row in rows if row["energy_type"] == "bev")
            row["range_cltc_km"] = ""
        self.assertIn("electric_required", self.mutate_rows(mutate))

    def test_nonbev_must_leave_battery_and_range_blank(self) -> None:
        def mutate(rows):
            row = next(row for row in rows if row["energy_type"] != "bev")
            row["battery_kwh"] = "1.5"
            row["range_cltc_km"] = "60"
        codes = self.mutate_rows(mutate)
        self.assertIn("nonelectric_must_be_blank", codes)
        result = validate_offline(
            self.tmp / f"{self._testMethodName}.csv", self.base_copy, BATCH_ONE_PROVENANCE
        )
        result_codes = {
            e["field"] for e in result["errors"] if e["code"] == "nonelectric_must_be_blank"
        }
        self.assertEqual(result_codes, {"battery_kwh", "range_cltc_km"})

    def test_illegal_energy_type_is_rejected(self) -> None:
        self.assertIn("energy_type", self.mutate_rows(lambda rows: rows[0].update(energy_type="hydrogen")))

    def test_unit_suffix_in_power_is_rejected(self) -> None:
        self.assertIn("type_number", self.mutate_rows(lambda rows: rows[0].update(power_kw="125kW")))

    def test_duplicate_id_is_rejected(self) -> None:
        self.assertIn("duplicate_in_batch", self.mutate_rows(lambda rows: rows[1].update(id=rows[0]["id"])))

    def test_duplicate_name_is_rejected(self) -> None:
        self.assertIn("duplicate_in_batch", self.mutate_rows(lambda rows: rows[1].update(name=rows[0]["name"])))

    def test_bad_source_url_is_rejected(self) -> None:
        codes = self.mutate_rows(lambda rows: rows[0].update(source_url="ftp://example.com/car"))
        self.assertTrue({"source_url_format", "source_url_unexpected"}.intersection(codes))

    def test_source_url_must_correspond_to_car_id(self) -> None:
        self.assertIn("source_id_mismatch", self.mutate_rows(lambda rows: rows[0].update(source_url="https://www.dongchedi.com/auto/params-carIds-1")))

    def test_raw_value_tamper_is_rejected(self) -> None:
        self.assertIn("raw_value_mismatch", self.mutate_rows(lambda rows: rows[0].update(length_mm=str(int(rows[0]["length_mm"]) + 1))))

    def test_collision_with_existing_library_is_rejected(self) -> None:
        self.assertIn("duplicate_against_library", self.mutate_rows(lambda rows: rows[0].update(id="lib_model3")))

    def test_raw_sha_tamper_is_rejected(self) -> None:
        header, rows = read_rows(BATCH_ONE_PROVENANCE)
        rows[0]["raw_sha256"] = "0" * 64
        path = self.tmp / "sha-tamper.csv"
        with path.open("w", encoding="utf-8-sig", newline="") as handle:
            writer = csv.DictWriter(handle, fieldnames=header, lineterminator="\n")
            writer.writeheader()
            writer.writerows(rows)
        codes = {e["code"] for e in validate_offline(BATCH_ONE_STAGING, self.base_copy, path)["errors"]}
        self.assertIn("raw_sha", codes)

    def test_missing_provenance_is_rejected(self) -> None:
        header, rows = read_rows(BATCH_ONE_PROVENANCE)
        path = self.tmp / "missing-prov.csv"
        with path.open("w", encoding="utf-8-sig", newline="") as handle:
            writer = csv.DictWriter(handle, fieldnames=header, lineterminator="\n")
            writer.writeheader()
            writer.writerows(rows[1:])
        codes = {e["code"] for e in validate_offline(BATCH_ONE_STAGING, self.base_copy, path)["errors"]}
        self.assertIn("provenance_count", codes)

    def test_wrong_manifest_energy_mapping_is_rejected(self) -> None:
        header, rows = read_rows(BATCH_ONE_STAGING)
        rows[0]["energy_type"] = "ice" if rows[0]["energy_type"] != "ice" else "hev"
        for col in ("battery_kwh", "range_cltc_km"):
            rows[0][col] = ""
        path = self.tmp / "wrong-energy.csv"
        with path.open("w", encoding="utf-8-sig", newline="") as handle:
            writer = csv.DictWriter(handle, fieldnames=header, lineterminator="\n")
            writer.writeheader()
            writer.writerows(rows)
        codes = {e["code"] for e in validate_offline(path, self.base_copy, BATCH_ONE_PROVENANCE)["errors"]}
        self.assertIn("raw_value_mismatch", codes)


class PhevErevGateTests(unittest.TestCase):
    """Batch-02 rule: PHEV/EREV carry CLTC pure-electric battery/range values."""

    @classmethod
    def setUpClass(cls) -> None:
        cls.tmp_context = tempfile.TemporaryDirectory()
        cls.tmp = Path(cls.tmp_context.name)
        cls.staging = COLLECTION_DIR / "batches" / "batch_02" / "staging.csv"
        cls.prov = COLLECTION_DIR / "batches" / "batch_02" / "staging_provenance.csv"
        cls.base = cls.tmp / "cars_library_before_batch_02.csv"
        shutil.copyfile(
            REPO_ROOT / "data" / "collection" / "reports" / "cars_library.before_batch_02_append.csv",
            cls.base,
        )

    @classmethod
    def tearDownClass(cls) -> None:
        cls.tmp_context.cleanup()

    def mutate(self, mutate) -> tuple[set[str], list[dict]]:
        header, rows = read_rows(self.staging)
        mutate(rows)
        path = self.tmp / f"{self._testMethodName}.csv"
        with path.open("w", encoding="utf-8-sig", newline="") as handle:
            writer = csv.DictWriter(handle, fieldnames=header, lineterminator="\n")
            writer.writeheader()
            writer.writerows(rows)
        result = validate_offline(path, self.base, self.prov)
        return {error["code"] for error in result["errors"]}, rows

    def test_batch_two_passes_and_has_both_new_energy_types(self) -> None:
        result = validate_offline(self.staging, self.base, self.prov)
        self.assertEqual(result["errors"], [])
        self.assertEqual(result["rows"], 15)
        self.assertEqual(result["base_library_rows"], 27)
        _, rows = read_rows(self.staging)
        self.assertEqual(sum(row["energy_type"] == "phev" for row in rows), 8)
        self.assertEqual(sum(row["energy_type"] == "erev" for row in rows), 7)
        self.assertTrue(all(row["battery_kwh"] and row["range_cltc_km"] for row in rows))

    def test_phev_missing_battery_is_rejected(self) -> None:
        def change(rows):
            next(row for row in rows if row["energy_type"] == "phev")["battery_kwh"] = ""
        self.assertIn("electric_required", self.mutate(change)[0])

    def test_erev_missing_cltc_range_is_rejected(self) -> None:
        def change(rows):
            next(row for row in rows if row["energy_type"] == "erev")["range_cltc_km"] = ""
        self.assertIn("electric_required", self.mutate(change)[0])

    def test_phev_values_must_come_from_raw_snapshot(self) -> None:
        def change(rows):
            next(row for row in rows if row["energy_type"] == "phev")["battery_kwh"] = "15"
        self.assertIn("raw_value_mismatch", self.mutate(change)[0])

    def test_erev_values_must_come_from_raw_snapshot(self) -> None:
        def change(rows):
            next(row for row in rows if row["energy_type"] == "erev")["range_cltc_km"] = "50"
        self.assertIn("raw_value_mismatch", self.mutate(change)[0])


if __name__ == "__main__":
    unittest.main(verbosity=2)
