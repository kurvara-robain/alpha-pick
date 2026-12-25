#!/usr/bin/env python3
"""
AlphaMind V3 本地验证版自动化验收测试套件 (T01–T23)
全部采用独立合成测试夹具（SYN001 等虚拟代码），不污染真实市场数据与用户资产。
"""
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import v3_engine as eng


def make_synthetic_kline(dates, opens, closes):
    return {"dates": dates, "opens": opens, "closes": closes}


class TestV3Acceptance(unittest.TestCase):
    # ── R01: T01–T04 条件语义与输入校验 ──────────────────────────
    def test_T01_basic_numeric_and_reasons(self):
        universe = [
            {"code": "SYN001", "name": "样本A", "pe": 10.0, "roe": 5.0, "listDate": "2020-01-01"},
            {"code": "SYN002", "name": "样本B", "pe": 40.0, "roe": 20.0, "listDate": "2020-01-01"},
        ]
        res_pe = eng.run_screening_v3(universe, [{"field": "pe", "op": "<", "value": 20}], [], "2025-06-01")
        self.assertEqual([c["code"] for c in res_pe["candidates"]], ["SYN001"])
        self.assertIn("10.00", res_pe["candidates"][0]["reasons"][0])

        res_roe = eng.run_screening_v3(universe, [{"field": "roe", "op": ">", "value": 15}], [], "2025-06-01")
        self.assertEqual([c["code"] for c in res_roe["candidates"]], ["SYN002"])
        self.assertIn("20.00", res_roe["candidates"][0]["reasons"][0])

    def test_T02_operators_and_closed_between(self):
        universe = [
            {"code": "SYN001", "name": "样本A", "pe": 10.0, "listDate": "2020-01-01"},
            {"code": "SYN002", "name": "样本B", "pe": 40.0, "listDate": "2020-01-01"},
            {"code": "SYN003", "name": "样本C", "pe": 20.0, "listDate": "2020-01-01"},
        ]
        r_le = eng.run_screening_v3(universe, [{"field": "pe", "op": "<=", "value": 20}], [], "2025-06-01")
        self.assertEqual([c["code"] for c in r_le["candidates"]], ["SYN001", "SYN003"])

        r_ge = eng.run_screening_v3(universe, [{"field": "pe", "op": ">=", "value": 20}], [], "2025-06-01")
        self.assertEqual([c["code"] for c in r_ge["candidates"]], ["SYN002", "SYN003"])

        r_eq = eng.run_screening_v3(universe, [{"field": "pe", "op": "=", "value": 20}], [], "2025-06-01")
        self.assertEqual([c["code"] for c in r_eq["candidates"]], ["SYN003"])

        r_bt = eng.run_screening_v3(universe, [{"field": "pe", "op": "between", "value": [10, 20]}], [], "2025-06-01")
        self.assertEqual([c["code"] for c in r_bt["candidates"]], ["SYN001", "SYN003"])

    def test_T03_reject_unknown_field_illegal_op_inverted_range_nan(self):
        universe = [{"code": "SYN001", "name": "样本A", "pe": 10.0, "listDate": "2020-01-01"}]
        for bad_cond in [
            {"field": "unknown_xyz", "op": "<", "value": 10},
            {"field": "pe", "op": "approx", "value": 10},
            {"field": "pe", "op": "between", "value": [30, 10]},
            {"field": "pe", "op": "<", "value": float("nan")},
        ]:
            with self.assertRaises(eng.ValidationError):
                eng.run_screening_v3(universe, [bad_cond], [], "2025-06-01")

    def test_T04_cashflow_all_missing_and_partial(self):
        # 整批缺失拒绝
        u_empty = [{"code": "SYN001", "name": "样本A", "pe": 10.0, "listDate": "2020-01-01"}]
        with self.assertRaises(eng.ValidationError) as ctx:
            eng.run_screening_v3(u_empty, [{"field": "ocf_4q", "op": ">", "value": 0}], [], "2025-06-01")
        self.assertEqual(ctx.exception.code, "ALL_NULL_FIELD")

        # A 四季全正、B 一季负、C 缺一季
        u_mix = [
            {
                "code": "SYN001", "name": "A", "listDate": "2020-01-01",
                "cashflow": [{"period": f"2024Q{i}", "value": 10.0} for i in range(1, 5)],
            },
            {
                "code": "SYN002", "name": "B", "listDate": "2020-01-01",
                "cashflow": [
                    {"period": "2024Q1", "value": 10.0}, {"period": "2024Q2", "value": -2.0},
                    {"period": "2024Q3", "value": 10.0}, {"period": "2024Q4", "value": 10.0},
                ],
            },
            {
                "code": "SYN003", "name": "C", "listDate": "2020-01-01",
                "cashflow": [{"period": f"2024Q{i}", "value": 10.0} for i in range(1, 4)],
            },
        ]
        res = eng.run_screening_v3(u_mix, [{"field": "ocf_4q", "op": ">", "value": 0}], [], "2025-06-01")
        self.assertEqual([c["code"] for c in res["candidates"]], ["SYN001"])
        excl_map = {e["code"]: e["reason"] for e in res["excludedSample"]}
        self.assertIn("非正", excl_map["SYN002"])
        self.assertIn("不足", excl_map["SYN003"])

    # ── R02: T05–T07 因子规则、方向、交集与稳定排序 ───────────────
    def test_T05_factor_only_desc_and_asc(self):
        universe = [
            {"code": "SYN001", "name": "A", "mom20": 1.0, "listDate": "2020-01-01"},
            {"code": "SYN002", "name": "B", "mom20": 4.0, "listDate": "2020-01-01"},
            {"code": "SYN003", "name": "C", "mom20": 3.0, "listDate": "2020-01-01"},
            {"code": "SYN004", "name": "D", "mom20": 2.0, "listDate": "2020-01-01"},
        ]
        f_desc = {"id": "f-mom", "name": "20日动量", "rule": {"field": "mom20", "dir": "desc", "topPct": 50}}
        r_desc = eng.run_screening_v3(universe, [], [f_desc], "2025-06-01")
        self.assertEqual([c["code"] for c in r_desc["candidates"]], ["SYN002", "SYN003"])

        f_asc = {"id": "f-mom-asc", "name": "20日反转", "rule": {"field": "mom20", "dir": "asc", "topPct": 50}}
        r_asc = eng.run_screening_v3(universe, [], [f_asc], "2025-06-01")
        self.assertEqual([c["code"] for c in r_asc["candidates"]], ["SYN001", "SYN004"])

    def test_T06_factor_intersection_and_tie_break(self):
        universe = [
            {"code": "SYN001", "name": "A", "mom20": 1.0, "pe": 10.0, "listDate": "2020-01-01"},
            {"code": "SYN002", "name": "B", "mom20": 4.0, "pe": 20.0, "listDate": "2020-01-01"},
            {"code": "SYN003", "name": "C", "mom20": 3.0, "pe": 30.0, "listDate": "2020-01-01"},
            {"code": "SYN004", "name": "D", "mom20": 2.0, "pe": 40.0, "listDate": "2020-01-01"},
        ]
        f1 = {"id": "f-mom", "name": "动量", "rule": {"field": "mom20", "dir": "desc", "topPct": 50}}
        f2 = {"id": "f-pe", "name": "低PE", "rule": {"field": "pe", "dir": "asc", "topPct": 50}}
        res = eng.run_screening_v3(universe, [], [f1, f2], "2025-06-01")
        self.assertEqual([c["code"] for c in res["candidates"]], ["SYN002"])

        # 同分按代码升序稳定排序（B/C 同为 4.0，取前 25% 即 1 只应稳定选 SYN002）
        universe[2]["mom20"] = 4.0
        f_top1 = {"id": "f-mom25", "name": "动量25%", "rule": {"field": "mom20", "dir": "desc", "topPct": 25}}
        r_tie = eng.run_screening_v3(universe, [], [f_top1], "2025-06-01")
        self.assertEqual([c["code"] for c in r_tie["candidates"]], ["SYN002"])

    def test_T07_reference_only_unknown_and_illegal_top_pct(self):
        universe = [{"code": "SYN001", "name": "A", "mom20": 5.0, "listDate": "2020-01-01"}]
        for bad_f in [
            {"id": "f-ref", "name": "参考因子"},  # 无 rule
            {"id": "f-bad", "name": "未知字段", "rule": {"field": "magic99", "dir": "desc", "topPct": 20}},
            {"id": "f-zero", "name": "零比例", "rule": {"field": "mom20", "dir": "desc", "topPct": 0}},
            {"id": "f-over", "name": "超比例", "rule": {"field": "mom20", "dir": "desc", "topPct": 101}},
        ]:
            with self.assertRaises(eng.ValidationError):
                eng.run_screening_v3(universe, [], [bad_f], "2025-06-01")

    # ── R03: T08–T10 严格 PIT 时点准入与未来数据不变性 ────────────
    def test_T08_pit_announce_date_and_future_mutation_invariance(self):
        stock = {
            "code": "SYN001", "name": "PIT样本", "listDate": "2020-01-01",
            "financialReports": [
                {"reportPeriod": "2024Q3", "availableDate": "2024-10-30", "roe": 10.0},
                {"reportPeriod": "2024FY", "availableDate": "2025-04-30", "roe": 18.0},
            ],
        }
        cond = [{"field": "roe", "op": ">", "value": 15}]
        r_mar = eng.run_screening_v3([stock], cond, [], "2025-03-31", strict_pit=True)
        self.assertEqual(r_mar["candidates"], [])

        r_may = eng.run_screening_v3([stock], cond, [], "2025-05-05", strict_pit=True)
        self.assertEqual([c["code"] for c in r_may["candidates"]], ["SYN001"])

        # 将 4 月 30 日公告的 ROE 从 18 改为 30，3 月结果保持不变
        stock["financialReports"][1]["roe"] = 30.0
        r_mar_after = eng.run_screening_v3([stock], cond, [], "2025-03-31", strict_pit=True)
        self.assertEqual(r_mar_after["candidates"], [])

    def test_T09_ipo_list_date_and_window_length(self):
        dates = [f"2025-01-{d:02d}" for d in range(1, 21)]  # 20 天仅有 19 个收益率，不足 20 日窗口
        klines = {"SYN001": make_synthetic_kline(dates, [10.0] * 20, [10.0 + i * 0.1 for i in range(20)])}
        u = [
            {"code": "SYN001", "name": "老股", "listDate": "2020-01-01", "pe": 12.0},
            {"code": "SYN002", "name": "次新股", "listDate": "2025-05-01", "pe": 12.0},
        ]
        # 3 月排除 5 月才上市的 SYN002
        r = eng.run_screening_v3(u, [{"field": "pe", "op": "<", "value": 20}], [], "2025-03-31", strict_pit=False)
        self.assertEqual([c["code"] for c in r["candidates"]], ["SYN001"])

        # 20 日窗口仅 19 个有效收益时，mom20 必须为 None，不得用短窗口冒充
        feats = eng.compute_pit_kline_features(klines["SYN001"], "2025-01-20")
        self.assertIsNone(feats["mom20"])

    def test_T10_strict_pit_blocks_missing_announce_dates(self):
        # 缺少 financialReports（无公告可用时间）时严格 PIT 必须阻断
        u = [{"code": "SYN001", "name": "无PIT样本", "listDate": "2020-01-01", "roe": 22.0}]
        with self.assertRaises(eng.ValidationError) as ctx:
            eng.run_screening_v3(u, [{"field": "roe", "op": ">", "value": 15}], [], "2025-05-01", strict_pit=True)
        self.assertEqual(ctx.exception.code, "PIT_DATA_GAPS")

    # ── R04: T11–T13 可手算交易账本与边界处理 ─────────────────────
    def test_T11_zero_fee_hand_calculated_nav(self):
        universe = [{"code": "SYN001", "name": "单股样本", "listDate": "2020-01-01"}]
        klines = {
            "SYN001": make_synthetic_kline(
                ["2025-06-02", "2025-06-03"],
                [50.0, 60.0],
                [50.0, 70.0],
            )
        }
        cfg = {
            "startDate": "2025-06-02", "endDate": "2025-06-03",
            "rebalance": "monthly", "capital": 10000.0, "topN": 1,
            "mode": "trade_sim", "codes": ["SYN001"],
            "commissionRate": 0.0, "minCommission": 0.0, "stampTaxRate": 0.0, "slippageRate": 0.0,
        }
        res = eng.run_backtest_v3(cfg, universe, klines)
        self.assertAlmostEqual(res["navHistory"][0]["cash"], 10000.0, places=2)
        self.assertAlmostEqual(res["navHistory"][0]["nav"], 10000.0, places=2)
        self.assertAlmostEqual(res["navHistory"][1]["cash"], 4000.0, places=2)
        self.assertAlmostEqual(res["navHistory"][1]["positionValue"], 7000.0, places=2)
        self.assertAlmostEqual(res["navHistory"][1]["nav"], 11000.0, places=2)

    def test_T12_slippage_and_commission_exact_math(self):
        universe = [{"code": "SYN001", "name": "单股样本", "listDate": "2020-01-01"}]
        klines = {
            "SYN001": make_synthetic_kline(
                ["2025-06-02", "2025-06-03"],
                [50.0, 60.0],
                [50.0, 70.0],
            )
        }
        cfg = {
            "startDate": "2025-06-02", "endDate": "2025-06-03",
            "rebalance": "monthly", "capital": 10000.0, "topN": 1,
            "mode": "trade_sim", "codes": ["SYN001"],
            "commissionRate": 0.00025, "minCommission": 5.0, "stampTaxRate": 0.0005, "slippageRate": 0.001,
        }
        res = eng.run_backtest_v3(cfg, universe, klines)
        self.assertEqual(len(res["trades"]), 1)
        tr = res["trades"][0]
        self.assertAlmostEqual(tr["price"], 60.06, places=2)
        self.assertAlmostEqual(tr["gross"], 6006.0, places=2)
        self.assertAlmostEqual(tr["fee"], 5.0, places=2)
        self.assertAlmostEqual(res["navHistory"][1]["cash"], 3989.0, places=2)
        self.assertAlmostEqual(res["navHistory"][1]["nav"], 10989.0, places=2)

    def test_T13_missing_open_missing_close_and_last_day_signal(self):
        # 1) 次日开盘缺失：成交量 0，现金原值且记录原因
        u = [{"code": "SYN001", "name": "缺价样本", "listDate": "2020-01-01"}]
        kl_miss_open = {
            "SYN001": make_synthetic_kline(
                ["2025-06-02", "2025-06-03"],
                [50.0, None],
                [50.0, 70.0],
            )
        }
        cfg = {
            "startDate": "2025-06-02", "endDate": "2025-06-03",
            "rebalance": "daily", "capital": 10000.0, "topN": 1,
            "mode": "trade_sim", "codes": ["SYN001"],
            "commissionRate": 0.0, "minCommission": 0.0, "stampTaxRate": 0.0, "slippageRate": 0.0,
        }
        r1 = eng.run_backtest_v3(cfg, u, kl_miss_open)
        self.assertEqual(len(r1["trades"]), 0)
        self.assertAlmostEqual(r1["navHistory"][1]["cash"], 10000.0, places=2)
        reasons = [x["reason"] for x in r1["unfilledOrders"]]
        self.assertIn("MISSING_OPEN_PRICE", reasons)
        self.assertIn("SIGNAL_AT_END_OF_RANGE", reasons)

        # 2) 已持有 100 股、次日缺收盘价：沿用末次有效价 70 估值并标注 staleValuationCodes
        kl_miss_close = {
            "SYN001": make_synthetic_kline(
                ["2025-06-02", "2025-06-03", "2025-06-04"],
                [50.0, 60.0, 70.0],
                [50.0, 70.0, None],
            )
        }
        cfg2 = {**cfg, "endDate": "2025-06-04", "rebalance": "monthly"}
        r2 = eng.run_backtest_v3(cfg2, u, kl_miss_close)
        self.assertAlmostEqual(r2["navHistory"][2]["positionValue"], 7000.0, places=2)
        self.assertIn("SYN001", r2["navHistory"][2]["staleValuationCodes"])

    # ── R05: T14–T16 资金贯通、指标手算与缺基准处理 ───────────────
    def test_T14_capital_100k_vs_500k_and_invalid_reject(self):
        u = [{"code": "SYN001", "name": "资金样本", "listDate": "2020-01-01"}]
        kl = {"SYN001": make_synthetic_kline(["2025-06-02", "2025-06-03"], [50.0, 50.0], [50.0, 55.0])}
        base = {
            "startDate": "2025-06-02", "endDate": "2025-06-03",
            "rebalance": "monthly", "topN": 1, "mode": "trade_sim", "codes": ["SYN001"],
            "commissionRate": 0.0, "minCommission": 0.0, "stampTaxRate": 0.0, "slippageRate": 0.0,
        }
        r10 = eng.run_backtest_v3({**base, "capital": 100000.0}, u, kl)
        r50 = eng.run_backtest_v3({**base, "capital": 500000.0}, u, kl)
        self.assertAlmostEqual(r10["navHistory"][0]["nav"], 100000.0, places=2)
        self.assertAlmostEqual(r50["navHistory"][0]["nav"], 500000.0, places=2)
        self.assertEqual(r10["trades"][0]["qty"], 2000)
        self.assertEqual(r50["trades"][0]["qty"], 10000)

        with self.assertRaises(eng.ValidationError):
            eng.run_backtest_v3({**base, "capital": -100}, u, kl)

    def test_T15_metrics_exact_nav_sequence(self):
        rows = [{"nav": v} for v in [100.0, 120.0, 90.0, 110.0]]
        m = eng.compute_performance_metrics(rows, [100.0, 110.0], 200.0, 105.0)
        self.assertAlmostEqual(m["totalReturn"], 10.0, places=2)
        self.assertAlmostEqual(m["maxDrawdown"], -25.0, places=2)
        self.assertIsNotNone(m["sharpe"])

    def test_T16_missing_benchmark_and_zero_vol_sharpe(self):
        u = [{"code": "SYN001", "name": "零波样本", "listDate": "2020-01-01"}]
        kl = {"SYN001": make_synthetic_kline(["2025-06-02", "2025-06-03", "2025-06-04"], [10.0, 10.0, 10.0], [10.0, 10.0, 10.0])}
        cfg = {
            "startDate": "2025-06-02", "endDate": "2025-06-04",
            "rebalance": "monthly", "capital": 10000.0, "topN": 1,
            "mode": "trade_sim", "codes": ["SYN001"],
            "commissionRate": 0.0, "minCommission": 0.0, "stampTaxRate": 0.0, "slippageRate": 0.0,
        }
        res = eng.run_backtest_v3(cfg, u, kl, benchmark_series=None)
        self.assertFalse(res["benchmarkAvailable"])
        self.assertIsNone(res["curve"][0]["benchmark"])
        self.assertIsNone(res["metrics"]["sharpe"])

    # ── R06 & R07: T17–T23 冻结复现、损坏阻断与任务契约 ───────────
    def test_T17_T18_snapshot_freeze_replay_and_corruption_block(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            live = root / "live"
            snap = root / "snap-A"
            (live / "kline").mkdir(parents=True)
            (live / "universe.json").write_text(
                json.dumps([{"code": "SYN001", "name": "快照A", "pe": 12.0, "listDate": "2020-01-01"}]),
                encoding="utf-8",
            )
            (live / "kline" / "SYN001.json").write_text(
                json.dumps(make_synthetic_kline(["2025-06-02", "2025-06-03"], [50.0, 60.0], [50.0, 70.0])),
                encoding="utf-8",
            )
            eng.freeze_snapshot(live, snap, ["universe.json", "kline/SYN001.json"], {"run": "A"})

            # T17: 修改 live 数据，snap 复现不受影响
            (live / "kline" / "SYN001.json").write_text(
                json.dumps(make_synthetic_kline(["2025-06-02", "2025-06-03"], [50.0, 99.0], [50.0, 120.0])),
                encoding="utf-8",
            )
            manifest = eng.verify_snapshot(snap)
            self.assertEqual(manifest["snapshotId"], "snap-A")

            # T18: 删除或篡改归档文件，校验必须明确失败
            (snap / "universe.json").unlink()
            with self.assertRaises(eng.ValidationError) as ctx:
                eng.verify_snapshot(snap)
            self.assertEqual(ctx.exception.code, "SNAPSHOT_CORRUPTED")

    def test_T20_T22_T23_cli_contract_and_isolation(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            data_dir = root / "data"
            (data_dir / "kline").mkdir(parents=True)
            (data_dir / "universe.json").write_text(
                json.dumps([{"code": "SYN001", "name": "CLI样本", "pe": 12.0, "listDate": "2020-01-01"}]),
                encoding="utf-8",
            )
            (data_dir / "kline" / "SYN001.json").write_text(
                json.dumps(make_synthetic_kline(["2025-06-02", "2025-06-03"], [50.0, 60.0], [50.0, 70.0])),
                encoding="utf-8",
            )

            # T20/T22: 非法参数必须退出非零且不产出成功文件
            bad_cfg = root / "bad.json"
            bad_out = root / "bad.out.json"
            bad_cfg.write_text(json.dumps({"capital": -5, "startDate": "2025-06-02", "endDate": "2025-06-03"}), encoding="utf-8")
            proc_bad = subprocess.run(
                [sys.executable, str(Path(__file__).parent / "v3_engine.py"), "--config-file", str(bad_cfg), "--output-file", str(bad_out), "--data-dir", str(data_dir)],
                capture_output=True, text=True,
            )
            self.assertNotEqual(proc_bad.returncode, 0)
            self.assertFalse(bad_out.exists())

            # T23: 连续执行三次有效任务，产物独立不串档
            for i, cap in enumerate([100000.0, 200000.0, 300000.0], start=1):
                cfg_p = root / f"ok-{i}.json"
                out_p = root / f"out-{i}.json"
                cfg_p.write_text(json.dumps({
                    "taskId": f"task-{i}", "runId": f"run-{i}",
                    "startDate": "2025-06-02", "endDate": "2025-06-03",
                    "rebalance": "monthly", "capital": cap, "topN": 1,
                    "mode": "trade_sim", "codes": ["SYN001"],
                }), encoding="utf-8")
                proc = subprocess.run(
                    [sys.executable, str(Path(__file__).parent / "v3_engine.py"), "--config-file", str(cfg_p), "--output-file", str(out_p), "--data-dir", str(data_dir)],
                    capture_output=True, text=True,
                )
                self.assertEqual(proc.returncode, 0, proc.stderr)
                parsed = json.loads(out_p.read_text(encoding="utf-8"))
                self.assertEqual(parsed["taskId"], f"task-{i}")
                self.assertEqual(parsed["runId"], f"run-{i}")
                self.assertAlmostEqual(parsed["config"]["capital"], cap, places=2)


if __name__ == "__main__":
    unittest.main(verbosity=2)
