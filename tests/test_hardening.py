"""P1 加固回归：入口防护、服务端可信重算、误差评估真值与门槛。"""
from __future__ import annotations

import asyncio
import copy
import io
import json
import os
from pathlib import Path
import unittest
from contextlib import redirect_stdout
from unittest import mock

from fastapi.testclient import TestClient

from backend import main
from backend.guard import ExplainGuard, source_allowed
from backend.trust import compute_trusted, validate_car_input
from scripts import evaluate as evaluation

ROOT = Path(__file__).resolve().parent.parent


def default_car_input() -> dict:
    return {
        "length_mm": 4700, "width_mm": 1850, "height_mm": 1440, "wheelbase_mm": 2875,
        "battery_kwh": 75, "motor_power_kw": 200, "cd": 0.22, "is_ev": True,
        "engine_displacement_l": 0, "config": {},
    }


class FakeSettings:
    api_key = "test-only"
    timeout_s = 8
    daily_limit = 100
    rate_limit_per_minute = 100
    max_concurrent = 2
    allowed_origins = ()


class ExplainGuardTests(unittest.TestCase):
    def test_per_minute_window_and_release(self):
        guard = ExplainGuard()
        self.assertIsNone(guard.admit("a", 2, 1, now=100.0))
        self.assertEqual(guard.admit("a", 2, 1, now=101.0), "too_many_concurrent")
        guard.release()
        self.assertIsNone(guard.admit("a", 2, 1, now=102.0))
        guard.release()
        self.assertEqual(guard.admit("a", 2, 1, now=103.0), "rate_limited")
        self.assertIsNone(guard.admit("b", 2, 1, now=104.0))  # 其他来源的桶独立
        guard.release()
        self.assertIsNone(guard.admit("a", 2, 1, now=161.0))  # 第一条已滑出 60s 窗口

    def test_daily_budget_resets_on_next_day(self):
        guard = ExplainGuard()
        # 固定一个明确日期的秒；使用时间戳避免依赖运行机器时区
        self.assertTrue(guard.consume_call(2, now=1766500000))
        self.assertTrue(guard.consume_call(2, now=1766500001))
        self.assertFalse(guard.consume_call(2, now=1766500002))
        self.assertTrue(guard.consume_call(2, now=1766500000 + 86400))

    def test_source_policy(self):
        self.assertTrue(source_allowed(None, "127.0.0.1:8000", None))
        self.assertTrue(source_allowed("http://127.0.0.1:8000", "127.0.0.1:8000", "same-origin"))
        self.assertFalse(source_allowed("https://evil.example", "127.0.0.1:8000", None))
        self.assertFalse(source_allowed("http://127.0.0.1:8001", "127.0.0.1:8000", None))
        self.assertFalse(source_allowed(None, "127.0.0.1:8000", "cross-site"))
        self.assertTrue(source_allowed("https://app.example", "127.0.0.1:8000", None, ("https://app.example",)))


class ExplainHttpHardeningTests(unittest.TestCase):
    def setUp(self):
        main.explain_guard.reset()

    def tearDown(self):
        main.explain_guard.reset()

    def _post(self, payload: dict, **headers):
        return TestClient(main.app).post("/api/explain", json=payload, headers=headers)

    def test_oversized_body_rejected_before_route(self):
        import os
        os.environ["EXPLAIN_ENABLED"] = "1"
        try:
            body = b"x" * (main.API_MAX_BODY_BYTES + 1)
            response = TestClient(main.app).post(
                "/api/explain", content=body, headers={"Content-Type": "application/json"}
            )
            self.assertEqual(response.status_code, 413)
            self.assertEqual(response.json()["error"], "payload_too_large")
        finally:
            os.environ.pop("EXPLAIN_ENABLED", None)

    def test_origin_checked_after_enabled_before_key(self):
        class NoKeySettings(FakeSettings):
            api_key = ""

        payload = {"engine_result": {}, "match_result": {}, "car_input": default_car_input()}
        with mock.patch.dict(os.environ, {"EXPLAIN_ENABLED": "1"}, clear=False), \
                mock.patch.object(main, "Settings", NoKeySettings):
            cross = self._post(payload, Origin="https://evil.example")
            same = self._post(payload, Origin="http://testserver")
        self.assertEqual(cross.status_code, 403)
        self.assertEqual(cross.json()["error"], "origin_not_allowed")
        self.assertEqual(same.status_code, 503)
        self.assertEqual(same.json()["error"], "no_api_key")

    def test_http_requires_car_input(self):
        payload = {"engine_result": {}, "match_result": {"matches": [{"rank": 1}]}, "car_input": None}
        with mock.patch.dict(os.environ, {"EXPLAIN_ENABLED": "1"}, clear=False), \
                mock.patch.object(main, "Settings", FakeSettings):
            response = self._post(payload, Origin="http://testserver")
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json()["error"], "car_input_required")

    def test_client_cannot_forge_scores_or_verified_numbers(self):
        expected_engine, expected_match, expected_brief = compute_trusted(default_car_input())
        forged = {
            "engine_result": {"acceleration_0_100s": 0.1, "range_cltc_km": 99999,
                              "manufacturing_cost_wan": 999999, "curb_weight_kg": 1,
                              "config": {"price_delta_cny": 0}},
            "match_result": {"matches": [{"car_id": "fake", "similarity": 1.0}]},
            "car_brief": {"is_ev": False, "energy_type": "ice"},
            "car_input": default_car_input(),
        }
        captured = {}

        async def fake_generate(cfg, req):
            captured["engine"] = req.engine_result.copy()
            captured["match"] = copy.deepcopy(req.match_result)
            captured["brief"] = req.car_brief.copy()
            return "仅用于测试的文案", None

        with mock.patch.dict(os.environ, {"EXPLAIN_ENABLED": "1"}, clear=False), \
                mock.patch.object(main, "Settings", FakeSettings), \
                mock.patch.object(main, "_generate", fake_generate):
            response = self._post(forged, Origin="http://testserver")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(captured["engine"], expected_engine)
        self.assertEqual(captured["match"], expected_match)
        self.assertEqual(captured["brief"], expected_brief)
        self.assertNotIn("fake", json.dumps(captured["match"], ensure_ascii=False))

    def test_invalid_car_input_rejected_without_model_call(self):
        payload = {"engine_result": {}, "match_result": {}, "car_input": {**default_car_input(), "length_mm": -1}}
        with mock.patch.dict(os.environ, {"EXPLAIN_ENABLED": "1"}, clear=False), \
                mock.patch.object(main, "Settings", FakeSettings), \
                mock.patch.object(main, "_generate", side_effect=AssertionError("非法参数不应调用模型")):
            response = self._post(payload, Origin="http://testserver")
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json()["error"], "invalid_car_input")

    def test_rate_limit_per_client_returns_429(self):
        class Tight(FakeSettings):
            rate_limit_per_minute = 2

        payload = {"engine_result": {}, "match_result": {}, "car_input": default_car_input()}

        async def fake_generate(cfg, req):
            return "ok", None

        with mock.patch.dict(os.environ, {"EXPLAIN_ENABLED": "1"}, clear=False), \
                mock.patch.object(main, "Settings", Tight), \
                mock.patch.object(main, "_generate", fake_generate):
            results = [self._post(payload, Origin="http://testserver") for _ in range(3)]
        self.assertEqual([r.status_code for r in results], [200, 200, 429])
        self.assertEqual(results[-1].json()["error"], "rate_limited")
        self.assertEqual(results[-1].headers.get("retry-after"), "60")

    def test_daily_limit_maps_to_429(self):
        async def fake_generate(cfg, req):
            return None, "daily_limit"

        payload = {"engine_result": {}, "match_result": {}, "car_input": default_car_input()}
        with mock.patch.dict(os.environ, {"EXPLAIN_ENABLED": "1"}, clear=False), \
                mock.patch.object(main, "Settings", FakeSettings), \
                mock.patch.object(main, "_generate", fake_generate):
            response = self._post(payload, Origin="http://testserver")
        self.assertEqual(response.status_code, 429)
        self.assertEqual(response.json()["error"], "daily_limit")


class TrustedComputeTests(unittest.TestCase):
    def test_valid_input_is_strict_and_normalized(self):
        clean = validate_car_input({**default_car_input(), "length_mm": 4700, "config": {"motor_layout": "dual_awd"}})
        self.assertEqual(clean["length_mm"], 4700.0)
        self.assertIsNot(clean, default_car_input())
        for patch in ({"length_mm": float("nan")}, {"is_ev": "true"}, {"extra": 1},
                      {"config": ["not-a-map"]}, {"config": {"x": 123}}, {"motor_power_kw": True}):
            with self.subTest(patch=patch), self.assertRaises(ValueError):
                validate_car_input({**default_car_input(), **patch})

    def test_recompute_is_deterministic_and_has_matches(self):
        a = compute_trusted(default_car_input())
        b = compute_trusted(default_car_input())
        self.assertEqual(a, b)
        self.assertEqual(len(a[1]["matches"]), 3)
        self.assertGreater(a[0]["manufacturing_cost_wan"], 0)

    def test_unknown_option_rejected(self):
        with self.assertRaises(ValueError):
            compute_trusted({**default_car_input(), "config": {"no_such_option": "x"}})


class EvaluationTests(unittest.TestCase):
    def test_current_calibration_set_has_one_explicit_failure(self):
        rows = evaluation.load_rows()
        report = evaluation.evaluate_rows(rows)
        self.assertEqual(report["total_rows"], 6)
        self.assertEqual(report["metrics"]["mass"]["observed"], 6)
        self.assertEqual(report["metrics"]["acceleration"]["observed"], 6)
        # 只有 3 台纯电有 CLTC 真值；不能拿 6 作续航分母
        self.assertEqual(report["metrics"]["range"]["observed"], 3)
        self.assertEqual(report["metrics"]["range"]["applicable"], 3)
        self.assertEqual(report["metrics"]["mass"]["failed"][0]["id"], "model3")
        self.assertAlmostEqual(report["metrics"]["mass"]["failed"][0]["error_pct"], 15.682, places=3)
        self.assertFalse(report["overall_pass"])

    def test_missing_truth_is_incomplete_not_skipped(self):
        rows = evaluation.load_rows()
        rows[0] = {**rows[0], "accel_0_100_s": ""}
        report = evaluation.evaluate_rows(rows)
        acc = report["metrics"]["acceleration"]
        self.assertEqual(acc["applicable"], 6)
        self.assertEqual(acc["observed"], 5)
        self.assertEqual(acc["missing"], 1)
        self.assertEqual(acc["status"], "incomplete")
        self.assertFalse(report["overall_pass"])

    def test_cli_uses_nonzero_exit_for_failed_gate(self):
        with redirect_stdout(io.StringIO()):
            self.assertEqual(evaluation.main([]), 1)


if __name__ == "__main__":
    unittest.main()
