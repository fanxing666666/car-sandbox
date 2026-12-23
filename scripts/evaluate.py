"""校验与误差评估 evaluate.py

职责：
1. 检查输入 CSV 的字段完整性和量级合理性（防止单位填错）
2. 逐行跑 simulate.py，按指标给出可复核的覆盖率、误差、达标数和失败案例
3. 用退出码表达门槛结果：0 全部有真值的指标达标且覆盖完整；1 有超阈值/缺测/数据问题

用法：
    python scripts/evaluate.py                         # 6 款拟合样本，只作回归/拟合检查
    python scripts/evaluate.py --csv <留出集.csv> --split external

注意：拟合样本上的误差不是泛化能力。外部验证的协议见 docs/VALIDATION.md；
本脚本只评误差，不改 CONSTANTS，也不会自动用测试结果反向调参。
"""

import argparse
import csv
import json
import sys
from pathlib import Path

# 把 scripts 目录加入路径，方便 import simulate
sys.path.insert(0, str(Path(__file__).parent))
from simulate import simulate  # noqa: E402

CSV_PATH = Path(__file__).parent.parent / "data" / "cars.csv"

# 先固定门槛再看结果：破百 10% 来自既有目标；质量 15% 与匹配容差同量级；
# 续航暂用 15% 作为回归预算（项目此前没有正式验收线，不能对外宣称已经达标）。
TARGETS_PCT = {"mass": 15.0, "acceleration": 10.0, "range": 15.0}
METRIC_LABELS = {"mass": "整备质量(kg)", "acceleration": "破百(s)", "range": "CLTC续航(km)"}

# 量级合理区间（用于抓单位填错，比如车长填成 480）
RANGES = {
    "length_mm": (3500, 6000),
    "width_mm": (1500, 2200),
    "height_mm": (1200, 2000),
    "wheelbase_mm": (2000, 3500),
    "curb_weight_kg": (800, 3200),
    "power_kw": (50, 800),
    "battery_kwh": (0, 150),
    "range_cltc_km": (0, 1200),
    "price_cny": (30000, 2000000),
    "displacement_l": (0.5, 8.0),
}


def load_rows() -> list[dict]:
    with open(CSV_PATH, encoding="utf-8") as f:
        return list(csv.DictReader(f))


def check_row(r: dict) -> list[str]:
    """单行数据校验，返回问题列表"""
    issues = []
    rid = r["id"]

    # 1. 必填字段
    for key in ("name", "brand", "year", "length_mm", "width_mm", "height_mm",
                "curb_weight_kg", "power_kw", "price_cny"):
        if not r.get(key, "").strip():
            issues.append(f"[{rid}] 必填字段为空: {key}")

    # 2. 量级检查
    for key, (lo, hi) in RANGES.items():
        val = r.get(key, "").strip()
        if not val:
            continue
        try:
            x = float(val)
        except ValueError:
            issues.append(f"[{rid}] {key} 不是数字: {val}")
            continue
        if not (lo <= x <= hi):
            issues.append(f"[{rid}] {key}={x} 超出合理区间 [{lo}, {hi}]，疑似单位错误")

    # 3. 纯电车必须有电池和续航
    battery = r.get("battery_kwh", "").strip()
    rng = r.get("range_cltc_km", "").strip()
    if battery and not rng:
        issues.append(f"[{rid}] 有电池容量但缺 CLTC 续航")
    if rng and not battery:
        issues.append(f"[{rid}] 有 CLTC 续航但缺电池容量")

    # 4. 溯源
    if not r.get("source_url", "").strip():
        issues.append(f"[{rid}] 缺 source_url（数据不可溯源）")

    # 5. 风阻系数
    if not r.get("cd", "").strip():
        issues.append(f"[{rid}] 缺风阻系数 cd")

    return issues


def eval_row(r: dict, is_ev: bool = True) -> dict:
    """对单款车跑仿真"""
    return simulate(
        length_mm=int(r["length_mm"]),
        width_mm=int(r["width_mm"]),
        height_mm=int(r["height_mm"]),
        battery_kwh=float(r["battery_kwh"]) if r["battery_kwh"].strip() else 0.0,
        motor_power_kw=float(r["power_kw"]),
        cd=float(r["cd"]) if r.get("cd", "").strip() else 0.25,
        is_ev=is_ev,
        # 排量必须传：燃油车的发动机质量 (35 kg/L) 与发动机 BOM 都靠它，
        # 不传等于按"未声明排量"评分，与页面口径不一致
        engine_displacement_l=float(r["displacement_l"]) if r.get("displacement_l", "").strip() else 0.0,
    )


def is_ev_row(row: dict) -> bool:
    """明确标注 energy_type 时以标注为准；旧标定表没有该列时用电池有无判断。"""
    energy = (row.get("energy_type") or "").strip().lower()
    if energy:
        return energy in {"bev", "ev", "pure_ev"}
    return bool((row.get("battery_kwh") or "").strip())


def evaluate_rows(rows: list[dict], thresholds: dict | None = None) -> dict:
    """返回结构化评估。每个指标只在「适用且有官方真值」的行上算误差。

    对纯电以外车型：质量、破百仍适用；续航不适用，既不算通过也不算失败。
    对适用但缺官方真值的行记入 missing，覆盖率下降并令整体状态 incomplete。
    """
    targets = dict(TARGETS_PCT if thresholds is None else thresholds)
    records = []
    data_issues = []
    for row in rows:
        rid = row.get("id") or "(missing id)"
        issues = check_row(row)
        data_issues.extend(issues)
        is_ev = is_ev_row(row)
        if issues and any(("必填字段为空" in x or "不是数字" in x or "超出合理区间" in x) for x in issues):
            records.append({"id": rid, "is_ev": is_ev, "error": "数据校验未通过，未参与误差评估", "metrics": {}})
            continue
        try:
            result = eval_row(row, is_ev=is_ev)
        except (KeyError, TypeError, ValueError) as err:
            records.append({"id": rid, "is_ev": is_ev, "error": f"仿真失败：{err}", "metrics": {}})
            continue
        specs = [
            ("mass", result["curb_weight_kg"], row.get("curb_weight_kg", ""), True),
            ("acceleration", result["acceleration_0_100s"], row.get("accel_0_100_s", ""), True),
            ("range", result["range_cltc_km"], row.get("range_cltc_km", ""), is_ev),
        ]
        metrics = {}
        for key, simulated, raw_truth, applicable in specs:
            if not applicable:
                continue
            truth = float(raw_truth) if str(raw_truth).strip() else None
            error_pct = (simulated - truth) / truth * 100 if truth else None
            metrics[key] = {
                "sim": round(float(simulated), 3),
                "truth": truth,
                "error_pct": round(error_pct, 3) if error_pct is not None else None,
                "within": abs(error_pct) <= targets[key] if error_pct is not None else False,
            }
        records.append({"id": rid, "is_ev": is_ev, "metrics": metrics})

    summary = {}
    for key, target in targets.items():
        rows_for_metric = [r for r in records if key in r.get("metrics", {})]
        observed = [r for r in rows_for_metric if r["metrics"][key]["truth"] is not None]
        failed = [
            {"id": r["id"], "sim": r["metrics"][key]["sim"], "truth": r["metrics"][key]["truth"],
             "error_pct": r["metrics"][key]["error_pct"]}
            for r in observed if not r["metrics"][key]["within"]
        ]
        errors = [r["metrics"][key]["error_pct"] for r in observed]
        applicable = len(rows_for_metric)
        summary[key] = {
            "target_pct": target,
            "applicable": applicable,
            "observed": len(observed),
            "missing": applicable - len(observed),
            "within_target": len(observed) - len(failed),
            "coverage_pct": round(len(observed) / applicable * 100, 1) if applicable else 100.0,
            "mae_pct": round(sum(abs(x) for x in errors) / len(errors), 2) if errors else None,
            "max_abs_error_pct": round(max(abs(x) for x in errors), 2) if errors else None,
            "bias_pct": round(sum(errors) / len(errors), 2) if errors else None,
            "failed": failed,
            "status": "not_applicable" if applicable == 0 else ("fail" if failed else ("pass" if len(observed) == applicable else "incomplete")),
        }
    overall_pass = not data_issues and all(m["status"] in {"pass", "not_applicable"} for m in summary.values())
    return {"total_rows": len(rows), "data_issues": data_issues, "records": records, "metrics": summary, "overall_pass": overall_pass}


def _print_report(report: dict, split: str, source: str) -> None:
    label = "拟合/标定样本（不能当作泛化验证）" if split == "calibration" else "外部留出样本"
    print(f"评估集：{label}；来源：{source}；共 {report['total_rows']} 款车")
    print("=" * 84)
    print("一、数据校验")
    if report["data_issues"]:
        print(f"发现 {len(report['data_issues'])} 个问题：")
        for issue in report["data_issues"]:
            print("  " + issue)
    else:
        print("字段/量级校验通过（只证明数据格式与量级，不代表模型准确）")
    print("\n二、逐指标误差（覆盖率与达标率分开看；未观测不进入误差分母）")
    print(f"{'指标':<16}{'门槛':>7}{'观测/适用':>11}{'覆盖':>7}{'达标':>7}{'MAE%':>8}{'最大|误差|%':>12}{'状态':<12}")
    for key, m in report["metrics"].items():
        obs = f"{m['observed']}/{m['applicable']}"
        mae = f"{m['mae_pct']:.2f}" if m["mae_pct"] is not None else "—"
        mx = f"{m['max_abs_error_pct']:.2f}" if m["max_abs_error_pct"] is not None else "—"
        print(f"{METRIC_LABELS[key]:<16}{m['target_pct']:>6.0f}%{obs:>11}{m['coverage_pct']:>6.1f}%{m['within_target']:>7}{mae:>8}{mx:>12}  {m['status']}")
    print("\n三、失败/缺失明细")
    any_detail = False
    for key, m in report["metrics"].items():
        for x in m["failed"]:
            any_detail = True
            print(f"  超门槛：{x['id']} {METRIC_LABELS[key]} 仿真 {x['sim']} / 官方 {x['truth']} = {x['error_pct']:+.2f}%（限 ±{m['target_pct']}%）")
        if m["missing"]:
            any_detail = True
            print(f"  缺真值：{METRIC_LABELS[key]} 有 {m['missing']} 条适用记录没有官方值，已记为未覆盖而非跳过")
    for r in report["records"]:
        if r.get("error"):
            any_detail = True
            print(f"  未计算：{r['id']} — {r['error']}")
    if not any_detail:
        print("  无")
    print("\n四、说明")
    print("  - 售价≠BOM成本，没有官方‘真实成本’；脚本不把成本溢价当作模型误差或合格证据。")
    print("  - 只读冻结的 scripts/simulate.py，不在评估时改常数；失败案例保留给人工分析。")
    print(f"结论：{'PASS（仅表示相对上述门槛与数据覆盖）' if report['overall_pass'] else 'FAIL（有超门槛、缺测或数据问题）'}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="车沙盒模型误差评估（不修改常数）")
    parser.add_argument("--csv", type=Path, default=CSV_PATH, help="车辆 CSV 路径")
    parser.add_argument("--split", choices=("calibration", "external"), default="calibration", help="评估集身份")
    parser.add_argument("--json", type=Path, default=None, help="可选：把结构化结果写到文件")
    args = parser.parse_args(argv)
    source = args.csv.resolve()
    if not source.is_file():
        print(f"找不到评估数据：{source}", file=sys.stderr)
        return 2
    with open(source, encoding="utf-8-sig", newline="") as f:
        rows = list(csv.DictReader(f))
    report = evaluate_rows(rows)
    report["split"] = args.split
    report["source"] = str(args.csv)
    _print_report(report, args.split, str(args.csv))
    if args.json:
        args.json.parent.mkdir(parents=True, exist_ok=True)
        args.json.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return 0 if report["overall_pass"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
