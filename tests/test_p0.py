"""发布的 P0 修正回归：能源切换、参考总价口径、AI 默认关闭。

运行：python -m unittest discover -s tests -p "test_*.py" -v
"""
from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
import shutil
import subprocess
import unittest
from unittest import mock

from backend import main, prompt, verify


ROOT = Path(__file__).resolve().parent.parent
ENGINE_RESULT = {
    "acceleration_0_100s": 5.2,
    "curb_weight_kg": 1800,
    "range_cltc_km": 600,
    "manufacturing_cost_wan": 17.3,
    "manufacturing_cost_cny": 173000,
    "config": {"price_delta_cny": 14500},
    "seats": 5,
}


class FrontendP0Tests(unittest.TestCase):
    def test_oneline_energy_switch_and_frontend_total(self):
        node = shutil.which("node")
        if not node:
            self.skipTest("未找到 Node.js，无法加载真实前端模块")
        script = ROOT / "tests" / "frontend_p0.test.mjs"
        result = subprocess.run(
            [node, str(script)],
            cwd=ROOT,
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=30,
        )
        self.assertEqual(
            result.returncode,
            0,
            f"Node 断言失败：\nSTDOUT:\n{result.stdout}\nSTDERR:\n{result.stderr}",
        )
        self.assertIn("frontend P0 checks passed", result.stdout)


class ReferenceTotalP0Tests(unittest.TestCase):
    def test_reference_total_helper_adds_option_delta(self):
        self.assertEqual(verify.reference_total_cost_wan(ENGINE_RESULT), 18.75)
        self.assertEqual(
            verify.reference_total_cost_wan({"manufacturing_cost_wan": 20, "config": {}}),
            20,
        )
        self.assertIsNone(verify.reference_total_cost_wan({}))

    def test_prompt_replaces_raw_bom_with_reference_total(self):
        ctx = prompt.build_context(ENGINE_RESULT, {}, {"is_ev": True})
        self.assertEqual(ctx["your_car"]["reference_total_cost_wan"], 18.75)
        self.assertNotIn("manufacturing_cost_wan", ctx["your_car"])
        self.assertNotIn("manufacturing_cost_cny", ctx["your_car"])
        serialized = json.dumps(ctx, ensure_ascii=False)
        self.assertNotIn("17.3", serialized)
        self.assertIn("18.75", serialized)

    def test_verifier_allows_the_derived_display_value(self):
        allowed = verify.collect_allowed(ENGINE_RESULT, {}, {"is_ev": True})
        self.assertIn(18.75, allowed)
        self.assertIn(5.2, allowed)
        self.assertIn(17.3, allowed)
        self.assertNotIn(19.75, allowed)


class ExplainSwitchP0Tests(unittest.TestCase):
    def test_switch_is_explicit_opt_in(self):
        for value in ("1", "true", " YES ", "On"):
            with self.subTest(value=value), mock.patch.dict(os.environ, {"EXPLAIN_ENABLED": value}):
                self.assertTrue(main.explain_enabled())
        for value in ("", "0", "false", "no", "off", "onon"):
            with self.subTest(value=value), mock.patch.dict(os.environ, {"EXPLAIN_ENABLED": value}):
                self.assertFalse(main.explain_enabled())
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("EXPLAIN_ENABLED", None)
            self.assertFalse(main.explain_enabled())

    @staticmethod
    def _request():
        return main.ExplainRequest(
            engine_result=ENGINE_RESULT,
            match_result={"matches": [{}]},
            car_brief={"is_ev": True},
        )

    def test_off_returns_before_reading_settings_or_calling_model(self):
        for env in ({"EXPLAIN_ENABLED": "0"}, {}):
            with self.subTest(env=env), mock.patch.dict(os.environ, env, clear=False):
                if not env:
                    os.environ.pop("EXPLAIN_ENABLED", None)
                with mock.patch.object(main, "Settings", side_effect=AssertionError("不应读取配置/key")), \
                        mock.patch.object(main, "_generate", side_effect=AssertionError("不应调用模型")):
                    response = asyncio.run(main.explain(self._request()))
                self.assertEqual(response.status_code, 503)
                self.assertEqual(json.loads(response.body)["error"], "explain_disabled")

    def test_enabled_keeps_existing_no_key_behaviour(self):
        class NoKeySettings:
            api_key = ""

        with mock.patch.dict(os.environ, {"EXPLAIN_ENABLED": "1"}), \
                mock.patch.object(main, "Settings", NoKeySettings), \
                mock.patch.object(main, "_generate", side_effect=AssertionError("没有 key 不应调用模型")):
            response = asyncio.run(main.explain(self._request()))
        self.assertEqual(response.status_code, 503)
        self.assertEqual(json.loads(response.body)["error"], "no_api_key")

    def test_enabled_accepts_successful_generation(self):
        class FakeSettings:
            api_key = "test-only"

        async def fake_generate(cfg, req):
            return "这是测试用文案", None

        with mock.patch.dict(os.environ, {"EXPLAIN_ENABLED": "1"}), \
                mock.patch.object(main, "Settings", FakeSettings), \
                mock.patch.object(main, "_generate", fake_generate):
            response = asyncio.run(main.explain(self._request()))
        self.assertEqual(response["text"], "这是测试用文案")
        self.assertEqual(response["limit"], prompt.MAX_CHARS)


if __name__ == "__main__":
    unittest.main()
