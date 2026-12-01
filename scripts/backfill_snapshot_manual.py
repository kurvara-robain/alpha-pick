#!/usr/bin/env python3
"""一次性补数：强制按指定交易日刷新 universe/indices/meta 三层快照。

场景：K 线已前滚到最新交易日，但 tushare_daily.py 因「无新数据日」
（latest_day=None）跳过了 universe.json / indices.json / meta.json 的刷新，
形成永久缺口。本脚本按指定交易日 YYYYMMDD 手动拉取 daily/daily_basic/index_daily，
刷新三层快照，幂等可重跑。

用法：python3 scripts/backfill_snapshot_manual.py 20261201
"""
import json
import os
import sys
from datetime import datetime

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import tushare_daily as td  # noqa: E402


def main() -> int:
    if len(sys.argv) < 2:
        print("usage: backfill_snapshot_manual.py YYYYMMDD")
        return 2
    day = sys.argv[1]
    d = td.dash(day)

    DATA = td.DATA_DIR

    # ── 1) universe.json 快照刷新（price/changePct/turnover/pe/pb/mktCap）──
    td.log(f"拉取 {d} daily + daily_basic …")
    daily_fields, daily_items = td.ts_call("daily", {"trade_date": day},
                                           "ts_code,open,high,low,close,pct_chg,vol,amount")
    if not daily_items:
        print(f"[FATAL] {d} daily 返回空（数据未出或非交易日）")
        return 3
    snap = td.rows_to_map(daily_fields, daily_items)
    dbas = td.rows_to_map(*td.ts_call("daily_basic", {"trade_date": day},
                                      "ts_code,turnover_rate,pe_ttm,pb,total_mv"))

    upath = os.path.join(DATA, "universe.json")
    with open(upath, encoding="utf-8") as fp:
        universe = json.load(fp)
    refreshed = 0
    for u in universe:
        row = snap.get(u["code"])
        if not row:
            continue  # 停牌：保留旧快照
        u["price"] = row["close"]
        if row.get("pct_chg") is not None:
            u["changePct"] = row["pct_chg"]
        b = dbas.get(u["code"])
        if b:
            if b.get("turnover_rate") is not None:
                u["turnover"] = b["turnover_rate"]
            u["pe"] = b.get("pe_ttm")
            u["pb"] = b.get("pb")
            if b.get("total_mv"):
                u["mktCap"] = round(b["total_mv"] / 1e4)  # 万元 → 亿元
        refreshed += 1
    td.write_json_atomic(upath, universe)
    td.log(f"universe.json 快照刷新 {refreshed}/{len(universe)} 只（口径日 {d}）")

    # ── 2) indices.json 指数点 + 快照值 ──
    ipath = os.path.join(DATA, "indices.json")
    with open(ipath, encoding="utf-8") as fp:
        idata = json.load(fp)
    series_by_code = {e["code"]: e for e in idata["series"]}
    updated = 0
    for i, (local_code, ts_code) in enumerate(td.INDEX_MAP):
        try:
            _, items = td.ts_call("index_daily",
                                  {"ts_code": ts_code, "start_date": day, "end_date": day},
                                  "ts_code,trade_date,close,pct_chg,vol")
            row = next((r for r in items if r[1] == day), None)
            if not row:
                print(f"  - {ts_code}: {d} 无数据")
                continue
            point = {"date": d, "close": row[2], "vol": row[4] or 0}
            entry = series_by_code.get(local_code)
            if entry:
                by_date = {p["date"]: p for p in entry["series"]}
                by_date[d] = point
                entry["series"] = [by_date[k] for k in sorted(by_date)][-td.KLINE_DAYS:]
                updated += 1
            if i < len(idata["indices"]):
                idata["indices"][i]["value"] = row[2]
                if row[3] is not None:
                    idata["indices"][i]["changePct"] = row[3]
            print(f"  ✓ {local_code} {d} close={row[2]} pct={row[3]}")
        except Exception as exc:
            print(f"  ✗ {ts_code}: {type(exc).__name__} {exc}")
    td.write_json_atomic(ipath, idata)
    td.log(f"indices.json 已写回：更新 {updated}/{len(td.INDEX_MAP)} 条序列")

    # ── 3) meta.json 涨跌家数 / 成交额 / 家数 ──
    mpath = os.path.join(DATA, "meta.json")
    with open(mpath, encoding="utf-8") as fp:
        meta = json.load(fp)
    meta["upCount"] = sum(1 for u in universe if (u.get("changePct") or 0) > 0)
    meta["downCount"] = sum(1 for u in universe if (u.get("changePct") or 0) < 0)
    amt = sum(r.get("amount") or 0 for r in snap.values())
    if amt > 0:
        meta["turnoverYi"] = round(amt / 1e5)  # 千元 → 亿元
    meta["stockCount"] = len(universe)
    meta["fetchedAt"] = datetime.now(td.CN_TZ).isoformat()
    td.write_json_atomic(mpath, meta)
    td.log(f"meta.json 已更新：up={meta['upCount']} down={meta['downCount']} "
           f"turnoverYi={meta['turnoverYi']} stockCount={meta['stockCount']}")

    print("DONE", flush=True)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except td.TushareFatal as e:
        print(f"[FATAL] {e}", flush=True)
        sys.exit(1)
