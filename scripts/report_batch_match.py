"""按批次复核：冻结的匹配引擎、只替换候选库，比较改前改后结果。

不修改 match.py / match_weights.yaml / cars_library.csv，只调用它们做报告。
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import match as matcher


ROOT = Path(__file__).resolve().parents[1]
REPORTS = ROOT / "data" / "collection" / "reports"

NEW_INPUTS = {
    "phev_demo": ({"length_mm": 4780, "width_mm": 1837, "height_mm": 1495,
                   "wheelbase_mm": 2718, "battery_kwh": 24.3, "motor_power_kw": 120,
                   "cd": 0.26, "is_ev": True, "energy_type": "phev"}, "PHEV：秦PLUS类输入"),
    "erev_demo": ({"length_mm": 4925, "width_mm": 1960, "height_mm": 1735,
                   "wheelbase_mm": 2920, "battery_kwh": 51, "motor_power_kw": 300,
                   "cd": 0.27, "is_ev": True, "energy_type": "erev"}, "EREV：理想L6类输入"),
}


def brief(result: dict) -> dict:
    return {
        "scope": {k: result["match_scope"].get(k) for k in
                  ("level", "energy_type", "group", "candidates", "degraded")},
        "matches": [{"rank": item.get("rank"), "car_id": item.get("car_id", item.get("id")),
                     "car_name": item.get("car_name"), "energy_type": item.get("energy_type"),
                     "similarity": item.get("similarity")} for item in result["matches"]],
        "cross": result.get("cross_energy_match"),
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--before-library", required=True, type=Path)
    parser.add_argument("--report", default=REPORTS / "match_diff_report_batch_02.json", type=Path)
    args = parser.parse_args()
    before = matcher.load_library(args.before_library)
    after = matcher.load_library(matcher.LIBRARY_PATH)
    cfg = matcher.load_weights()
    env = dict(os.environ, PYTHONUTF8="1")

    demo = []
    for label, car_input in matcher.DEMO_INPUTS:
        engine = matcher._run_engine(car_input)
        b1 = matcher.match(car_input, engine, before, cfg)
        a1 = matcher.match(car_input, engine, after, cfg)
        a2 = matcher.match(car_input, engine, after, cfg)
        # Top 3 can legitimately change when the candidate pool grows.  Also
        # compare every old in-scope candidate's score, not just the old Top 3.
        all_before = matcher.match(car_input, engine, before, cfg, top_n=len(before))
        all_after = matcher.match(car_input, engine, after, cfg, top_n=len(after))
        old_scores = {m["car_id"]: m["similarity"] for m in all_before["matches"]}
        new_scores = {m["car_id"]: m["similarity"] for m in all_after["matches"]}
        old_ranks = {m["car_id"]: m["rank"] for m in all_before["matches"]}
        new_ranks = {m["car_id"]: m["rank"] for m in all_after["matches"]}
        missing_old = sorted(set(old_scores) - set(new_scores))
        deltas = [abs(new_scores[car_id] - score) for car_id, score in old_scores.items()
                  if car_id in new_scores]
        stability = {
            "old_in_scope_candidates": len(old_scores),
            "checked_old_candidates": len(deltas),
            "missing_from_after_scope": missing_old,
            "similarity_unchanged": not missing_old and all(delta == 0 for delta in deltas),
            "max_rounded_similarity_delta": max(deltas, default=0),
            "rank_changed_candidates": sum(
                old_ranks[car_id] != new_ranks[car_id] for car_id in new_ranks if car_id in old_ranks
            ),
            "old_top3_still_in_top3": [
                m["car_id"] for m in b1["matches"] if m["car_id"] in {x["car_id"] for x in a1["matches"]}
            ],
        }
        demo.append({"label": label, "before": brief(b1), "after": brief(a1),
                     "before_matches_after": matcher._dump(b1) == matcher._dump(a1),
                     "stable_after_repeat": matcher._dump(a1) == matcher._dump(a2),
                     "old_candidate_stability": stability})

    new_types = []
    for stem, (car_input, label) in NEW_INPUTS.items():
        input_path = REPORTS / f"{stem}_input.json"
        input_path.write_text(json.dumps({"car_input": car_input, "top_n": 3}, ensure_ascii=False,
                                         indent=2), encoding="utf-8")
        old = matcher.match(car_input, matcher._run_engine(car_input), before, cfg)
        proc = subprocess.run([sys.executable, str(ROOT / "scripts" / "match.py"), "--input",
                               str(input_path)], capture_output=True, env=env, check=True)
        proc_again = subprocess.run([sys.executable, str(ROOT / "scripts" / "match.py"), "--input",
                                     str(input_path)], capture_output=True, env=env, check=True)
        output_path = REPORTS / f"{stem}_match.json"
        output_path.write_bytes(proc.stdout)
        result = json.loads(proc.stdout.decode("utf-8"))
        (REPORTS / f"{stem}_match.json").write_text(
            json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
        new_types.append({"label": label, "input": car_input,
                          "before_scope": brief(old)["scope"], "after": brief(result),
                          "stable_after_repeat": proc.stdout == proc_again.stdout})

    report = {
        "before_library": {"rows": len(before), "energy_counts": dict(sorted(Counter(c["energy_type"] for c in before).items()))},
        "after_library": {"rows": len(after), "energy_counts": dict(sorted(Counter(c["energy_type"] for c in after).items()))},
        "old_rows_unchanged": all(next(c for c in after if c["id"] == row["id"]) == row for row in before),
        "added_ids": sorted(c["id"] for c in after if c["id"] not in {row["id"] for row in before}),
        "demo_scenarios": demo,
        "new_energy_scenarios": new_types,
    }
    args.report.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    for item in demo:
        print(item["label"], "before==after", item["before_matches_after"],
              "repeat", item["stable_after_repeat"], item["after"]["scope"]["level"],
              item["after"]["scope"]["candidates"], "old_scores_stable",
              item["old_candidate_stability"]["similarity_unchanged"],
              f"({item['old_candidate_stability']['checked_old_candidates']} checked)")
    for item in new_types:
        print(item["label"], "before", item["before_scope"], "after", item["after"]["scope"])
        for m in item["after"]["matches"]:
            print("  ", m["rank"], m["car_id"], m["car_name"], m["similarity"])
    print("old_rows_unchanged", report["old_rows_unchanged"], "report", args.report)


if __name__ == "__main__":
    main()
