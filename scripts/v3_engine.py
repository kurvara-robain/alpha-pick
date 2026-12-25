#!/usr/bin/env python3
"""
AlphaMind V3 权威本地计算引擎 (R00–R06)
- R01: 严格条件语义与输入校验（<, <=, >, >=, =, 闭区间 between；未知字段/非法算子/全空批拒绝）
- R02: 可执行因子规则（方向、百分位 ceil(N*topPct/100)、交集、同分按代码升序、无暗排序、完整证据）
- R03: 三类计算许可（fixed_replay / rolling_rescreen / trade_sim）与严格 PIT 准入
- R04: 事件驱动交易账本（次日开盘成交、先卖后买、100股整手、禁透支/做空、缺价处理与完整流水）
- R05: 资金/费用/滑点参数贯通与统一指标口径（含基准缺失/零波动不适用处理）
- R06: 基于冻结快照目录的 SHA-256 完整性校验与可复现执行
"""
from __future__ import annotations

import argparse
import bisect
import hashlib
import json
import math
import shutil
import sys
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

try:
    import runtime_compat  # noqa: F401
except Exception:
    pass

ENGINE_VERSION = "v3.0.0"

# ── R01 唯一规则注册表 ─────────────────────────────────────────
NUMERIC_OPS = {"<", "<=", ">", ">=", "=", "between"}
SUPPORTED_FIELDS: Dict[str, Dict[str, Any]] = {
    "pe": {"kind": "number", "positive_only": True, "unit": "倍", "pit_type": "financial"},
    "pb": {"kind": "number", "positive_only": True, "unit": "倍", "pit_type": "financial"},
    "roe": {"kind": "number", "positive_only": False, "unit": "%", "pit_type": "financial"},
    "mktCap": {"kind": "number", "positive_only": True, "unit": "亿", "pit_type": "market"},
    "turnover": {"kind": "number", "positive_only": False, "unit": "%", "pit_type": "market"},
    "aiScore": {"kind": "number", "positive_only": False, "unit": "分", "pit_type": "model"},
    "mom20": {"kind": "number", "positive_only": False, "unit": "%", "pit_type": "price", "window": 20},
    "mom60": {"kind": "number", "positive_only": False, "unit": "%", "pit_type": "price", "window": 60},
    "vol20": {"kind": "number", "positive_only": False, "unit": "%", "pit_type": "price", "window": 20},
    "vol60": {"kind": "number", "positive_only": False, "unit": "%", "pit_type": "price", "window": 60},
    "mom_rank": {"kind": "rank", "ops": {"top_pct"}, "pit_type": "price"},
    "mom_range": {"kind": "range", "ops": {"between"}, "pit_type": "price"},
    "above_ma": {"kind": "ma", "ops": {">", ">=", "="}, "pit_type": "price"},
    "exclude_st": {"kind": "bool", "ops": {"="}, "pit_type": "status"},
    "exclude_subnew": {"kind": "bool", "ops": {"="}, "pit_type": "listing"},
    "list_years": {"kind": "number", "positive_only": True, "unit": "年", "pit_type": "listing"},
    "ocf_4q": {"kind": "cashflow", "ops": {">", "="}, "pit_type": "financial"},
    "industry": {"kind": "string", "ops": {"contains", "="}, "pit_type": "meta"},
}

# ── R02 唯一可执行因子字段注册表 ──────────────────────────────
EXECUTABLE_FACTOR_FIELDS = {"pe", "pb", "roe", "mktCap", "turnover", "mom20", "mom60", "vol20", "vol60", "sharpe20"}


class ValidationError(ValueError):
    def __init__(self, code: str, message: str, fields: Optional[List[str]] = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.fields = fields or []


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def sha256_json(obj: Any) -> str:
    canonical = json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def is_finite_number(v: Any) -> bool:
    if isinstance(v, bool):
        return False
    if not isinstance(v, (int, float)):
        return False
    return math.isfinite(v)


def validate_date_str(d: Any, field_name: str) -> str:
    if not isinstance(d, str) or len(d) != 10:
        raise ValidationError("INVALID_DATE", f"{field_name} 必须为 YYYY-MM-DD 格式", [field_name])
    try:
        datetime.strptime(d, "%Y-%m-%d")
    except ValueError:
        raise ValidationError("INVALID_DATE", f"{field_name} 日期无效: {d}", [field_name])
    return d


# ═══════════════════════════════════════════════════════════════
# R01: 条件校验与求值
# ═══════════════════════════════════════════════════════════════

def validate_condition(cond: Dict[str, Any], idx: int = 0) -> None:
    if not isinstance(cond, dict):
        raise ValidationError("INVALID_CONDITION", f"条件 #{idx} 格式非法", [f"conditions[{idx}]"])
    field = cond.get("field")
    op = cond.get("op")
    val = cond.get("value")

    if not isinstance(field, str) or field not in SUPPORTED_FIELDS:
        raise ValidationError("UNKNOWN_FIELD", f"不支持的条件字段: {field}", [str(field)])

    spec = SUPPORTED_FIELDS[field]
    kind = spec["kind"]

    if kind == "number":
        if op not in NUMERIC_OPS:
            raise ValidationError("INVALID_OPERATOR", f"字段 {field} 不支持运算符: {op}", [field])
        if op == "between":
            if not (isinstance(val, (list, tuple)) and len(val) == 2 and is_finite_number(val[0]) and is_finite_number(val[1])):
                raise ValidationError("INVALID_VALUE", f"字段 {field} 的 between 区间必须为两个有限数值", [field])
            if float(val[0]) > float(val[1]):
                raise ValidationError("INVERTED_RANGE", f"字段 {field} 的区间下限大于上限: {val}", [field])
        else:
            if not is_finite_number(val):
                raise ValidationError("INVALID_VALUE", f"字段 {field} 的阈值必须为有限数值: {val}", [field])
    elif kind == "rank":
        if op not in spec["ops"]:
            raise ValidationError("INVALID_OPERATOR", f"字段 {field} 不支持运算符: {op}", [field])
        if not is_finite_number(val) or not (0 < float(val) <= 100):
            raise ValidationError("INVALID_VALUE", f"字段 {field} 的百分比必须在 (0, 100]", [field])
        win = cond.get("window", 20)
        if win not in (20, 60):
            raise ValidationError("INVALID_WINDOW", f"字段 {field} 不支持窗口期: {win}（仅支持 20/60）", [field])
    elif kind == "range":
        if op not in spec["ops"]:
            raise ValidationError("INVALID_OPERATOR", f"字段 {field} 不支持运算符: {op}", [field])
        if not (isinstance(val, (list, tuple)) and len(val) == 2 and is_finite_number(val[0]) and is_finite_number(val[1])):
            raise ValidationError("INVALID_VALUE", f"字段 {field} 区间必须为两个有限数值", [field])
        if float(val[0]) > float(val[1]):
            raise ValidationError("INVERTED_RANGE", f"字段 {field} 区间倒置: {val}", [field])
    elif kind == "ma":
        if op not in spec["ops"]:
            raise ValidationError("INVALID_OPERATOR", f"字段 {field} 不支持运算符: {op}", [field])
        if not is_finite_number(val) or int(val) not in (5, 10, 20, 60):
            raise ValidationError("INVALID_WINDOW", f"均线窗口不支持: {val}", [field])
    elif kind == "bool":
        if op not in spec["ops"]:
            raise ValidationError("INVALID_OPERATOR", f"字段 {field} 不支持运算符: {op}", [field])
    elif kind == "cashflow":
        if op not in spec["ops"]:
            raise ValidationError("INVALID_OPERATOR", f"字段 {field} 不支持运算符: {op}", [field])
    elif kind == "string":
        if op not in spec["ops"] or not isinstance(val, str) or not val.strip():
            raise ValidationError("INVALID_VALUE", f"字段 {field} 需要非空字符串值", [field])


def compare_numeric(v: float, op: str, target: Any) -> bool:
    if op == "<":
        return v < float(target)
    if op == "<=":
        return v <= float(target)
    if op == ">":
        return v > float(target)
    if op == ">=":
        return v >= float(target)
    if op == "=":
        return abs(v - float(target)) <= 1e-9
    if op == "between":
        lo, hi = float(target[0]), float(target[1])
        return lo <= v <= hi  # R01: 闭区间 [lo, hi]
    raise ValidationError("INVALID_OPERATOR", f"不支持的数值运算符: {op}")


def validate_factor_rule(factor: Dict[str, Any], idx: int = 0) -> None:
    if not isinstance(factor, dict):
        raise ValidationError("INVALID_FACTOR", f"因子 #{idx} 格式非法", [f"factors[{idx}]"])
    fid = factor.get("id")
    if not isinstance(fid, str) or not fid.strip():
        raise ValidationError("UNKNOWN_FACTOR", f"因子 #{idx} 缺少有效 ID", [f"factors[{idx}]"])
    rule = factor.get("rule")
    if not isinstance(rule, dict):
        raise ValidationError("REFERENCE_ONLY_FACTOR", f"因子 {fid} 为参考因子（无可执行 rule），禁止参与计算", [fid])
    field = rule.get("field")
    direction = rule.get("dir")
    top_pct = rule.get("topPct")
    if field not in EXECUTABLE_FACTOR_FIELDS:
        raise ValidationError("UNKNOWN_FACTOR_FIELD", f"因子 {fid} 引用了未登记字段: {field}", [fid])
    if direction not in ("asc", "desc"):
        raise ValidationError("INVALID_FACTOR_DIR", f"因子 {fid} 方向非法: {direction}", [fid])
    if not is_finite_number(top_pct) or not (0 < float(top_pct) <= 100):
        raise ValidationError("INVALID_TOP_PCT", f"因子 {fid} 的 topPct 必须在 (0, 100]: {top_pct}", [fid])


# ═══════════════════════════════════════════════════════════════
# R03: 严格 PIT 时点特征解析
# ═══════════════════════════════════════════════════════════════

def resolve_pit_financial(stock: Dict[str, Any], field: str, as_of_date: str, strict_pit: bool) -> Tuple[Optional[float], Optional[str]]:
    """
    解析财务字段：
    - 若股票携带 financialReports（含 announceDate / availableDate），严格取 <= as_of_date 最新一期；
    - 否则在 strict_pit 模式下拒绝（返回 missing_pit 原因），在非严格模式下读取截面值。
    """
    reports = stock.get("financialReports")
    if isinstance(reports, list):
        valid = []
        for r in reports:
            avail = r.get("availableDate") or r.get("announceDate")
            if isinstance(avail, str) and avail <= as_of_date and field in r and is_finite_number(r[field]):
                valid.append((avail, r.get("reportPeriod", ""), float(r[field])))
        if not valid:
            return None, f"{field} 在 {as_of_date} 前无已公告财务数据"
        valid.sort(key=lambda x: (x[0], x[1]))
        return valid[-1][2], None

    if strict_pit:
        return None, f"{field} 缺少公告可用时间（PIT 不足）"

    raw = stock.get(field)
    if is_finite_number(raw):
        return float(raw), None
    return None, f"{field} 缺失"


def resolve_pit_cashflow_4q(stock: Dict[str, Any], as_of_date: str, strict_pit: bool) -> Tuple[Optional[bool], Optional[str]]:
    cf = stock.get("cashflow")
    if not isinstance(cf, list) or len(cf) == 0:
        return None, "缺少现金流数据"
    eligible = []
    for q in cf:
        avail = q.get("availableDate") or q.get("announceDate")
        if strict_pit:
            if not isinstance(avail, str) or avail > as_of_date:
                continue
        elif isinstance(avail, str) and avail > as_of_date:
            continue
        val = q.get("value")
        if is_finite_number(val):
            eligible.append((q.get("period", ""), float(val)))
    if len(eligible) < 4:
        return False, f"有效单季现金流仅 {len(eligible)} 季（不足连续 4 季）"
    # 取最近 4 季
    recent4 = sorted(eligible, key=lambda x: x[0], reverse=True)[:4]
    if all(v > 0 for _, v in recent4):
        return True, None
    return False, "最近 4 季存在经营现金流非正季度"


def compute_pit_kline_features(kl: Dict[str, Any], as_of_date: str) -> Dict[str, Optional[float]]:
    """严格仅使用 <= as_of_date 的 K 线计算 20/60 日动量、均线与波动率；窗口不足返回 None。"""
    dates = kl.get("dates") or []
    closes = kl.get("closes") or []
    idx = bisect.bisect_right(dates, as_of_date) - 1
    out: Dict[str, Optional[float]] = {
        "close": None,
        "mom20": None,
        "mom60": None,
        "vol20": None,
        "vol60": None,
        "aboveMa20": None,
        "ma20": None,
    }
    if idx < 0 or idx >= len(closes):
        return out
    c_now = closes[idx]
    if not is_finite_number(c_now) or float(c_now) <= 0:
        return out
    out["close"] = float(c_now)

    # 严格 20 日窗口（需至少 20 个有效收益，即 idx >= 20 且所有收盘 > 0）
    if idx >= 20:
        win21 = closes[idx - 20 : idx + 1]
        if all(is_finite_number(x) and float(x) > 0 for x in win21):
            c_20 = float(win21[0])
            out["mom20"] = ((float(c_now) / c_20) - 1.0) * 100.0
            win20 = [float(x) for x in win21[1:]]
            ma20 = sum(win20) / 20.0
            out["ma20"] = ma20
            out["aboveMa20"] = 1.0 if float(c_now) > ma20 else 0.0
            rets = [float(win21[k]) / float(win21[k - 1]) - 1.0 for k in range(1, len(win21))]
            mean_r = sum(rets) / len(rets)
            var_r = sum((r - mean_r) ** 2 for r in rets) / max(len(rets) - 1, 1)
            out["vol20"] = math.sqrt(var_r) * math.sqrt(252.0) * 100.0

    # 严格 60 日窗口
    if idx >= 60:
        win61 = closes[idx - 60 : idx + 1]
        if all(is_finite_number(x) and float(x) > 0 for x in win61):
            c_60 = float(win61[0])
            out["mom60"] = ((float(c_now) / c_60) - 1.0) * 100.0
            rets60 = [float(win61[k]) / float(win61[k - 1]) - 1.0 for k in range(1, len(win61))]
            mean60 = sum(rets60) / len(rets60)
            var60 = sum((r - mean60) ** 2 for r in rets60) / max(len(rets60) - 1, 1)
            out["vol60"] = math.sqrt(var60) * math.sqrt(252.0) * 100.0

    return out


# ═══════════════════════════════════════════════════════════════
# R01 + R02 + R03: 统一筛选器
# ═══════════════════════════════════════════════════════════════

def run_screening_v3(
    universe: List[Dict[str, Any]],
    conditions: List[Dict[str, Any]],
    factors: List[Dict[str, Any]],
    as_of_date: str,
    klines: Optional[Dict[str, Dict[str, Any]]] = None,
    strict_pit: bool = False,
    sort_spec: Optional[Dict[str, str]] = None,
    top_n: Optional[int] = None,
) -> Dict[str, Any]:
    """
    V3 权威筛选函数：
    - 校验所有条件与因子规则，非法直接抛 ValidationError；
    - 无条件且无因子时拒绝（必须显式配置）；
    - R03: strict_pit=True 时检查 PIT 完整性，缺失历史公告/成分直接阻断并列出缺口；
    - 返回完整候选列表（含全量证据、不截断）及排除统计。
    """
    validate_date_str(as_of_date, "asOfDate")
    if not isinstance(universe, list) or len(universe) == 0:
        raise ValidationError("EMPTY_UNIVERSE", "股票池为空，无法筛选", ["universe"])
    if len(conditions) == 0 and len(factors) == 0:
        raise ValidationError("EMPTY_RULES", "未提供任何策略条件或可执行因子，禁止默认全选", ["conditions", "factors"])

    for i, c in enumerate(conditions):
        validate_condition(c, i)
    for i, f in enumerate(factors):
        validate_factor_rule(f, i)
    if top_n is not None and (not is_finite_number(top_n) or int(top_n) < 1):
        raise ValidationError("INVALID_TOP_N", f"topN 必须为正整数: {top_n}", ["topN"])

    # R03: 严格 PIT 准入检查
    data_gaps: List[str] = []
    if strict_pit:
        need_fin_fields = set()
        for c in conditions:
            if SUPPORTED_FIELDS[c["field"]].get("pit_type") == "financial":
                need_fin_fields.add(c["field"])
        for f in factors:
            fld = f["rule"]["field"]
            if fld in ("pe", "pb", "roe"):
                need_fin_fields.add(fld)

        if need_fin_fields:
            has_any_pit_fin = any(
                isinstance(s.get("financialReports"), list) or (
                    "ocf_4q" in need_fin_fields
                    and isinstance(s.get("cashflow"), list)
                    and any("availableDate" in q or "announceDate" in q for q in s.get("cashflow", []))
                )
                for s in universe
            )
            if not has_any_pit_fin:
                data_gaps.append(
                    f"缺少历史公告可用时间（financialReports/announceDate），无法在严格 PIT 模式下验证 {', '.join(sorted(need_fin_fields))}"
                )

        has_list_date = any(isinstance(s.get("listDate"), str) and len(s["listDate"]) == 10 for s in universe)
        if not has_list_date:
            data_gaps.append("缺少股票上市日期（listDate），无法确定历史可交易股票范围")

        if data_gaps:
            raise ValidationError("PIT_DATA_GAPS", "；".join(data_gaps), sorted(need_fin_fields) or ["pit"])

    # 构造该时点的股票特征视图（先按 listDate 过滤未上市股票）
    eligible_stocks: List[Dict[str, Any]] = []
    excluded_records: List[Dict[str, Any]] = []
    for s in universe:
        code = str(s.get("code", ""))
        name = str(s.get("name", code))
        list_date = s.get("listDate")
        if isinstance(list_date, str) and len(list_date) == 10 and list_date > as_of_date:
            excluded_records.append({"code": code, "name": name, "reason": f"上市日期 {list_date} 晚于基准日 {as_of_date}"})
            continue
        delist_date = s.get("delistDate")
        if isinstance(delist_date, str) and len(delist_date) == 10 and delist_date <= as_of_date:
            excluded_records.append({"code": code, "name": name, "reason": f"已于 {delist_date} 退市"})
            continue

        view = dict(s)
        if klines is not None and code in klines:
            feats = compute_pit_kline_features(klines[code], as_of_date)
            for k, v in feats.items():
                view[k] = v
        eligible_stocks.append(view)

    # 预检查：若某条件字段在整批股票中全部缺失，直接拒绝计算（R01）
    for c in conditions:
        fld = c["field"]
        if fld == "ocf_4q":
            if not any(isinstance(s.get("cashflow"), list) and len(s["cashflow"]) > 0 for s in eligible_stocks):
                raise ValidationError("ALL_NULL_FIELD", "整批股票均缺少现金流数据（ocf_4q），拒绝计算", ["ocf_4q"])
        elif SUPPORTED_FIELDS[fld]["kind"] == "number":
            valid_count = 0
            for s in eligible_stocks:
                if SUPPORTED_FIELDS[fld].get("pit_type") == "financial":
                    val, _ = resolve_pit_financial(s, fld, as_of_date, strict_pit)
                else:
                    raw = s.get(fld)
                    val = float(raw) if is_finite_number(raw) else None
                if val is not None:
                    valid_count += 1
            if valid_count == 0:
                raise ValidationError("ALL_NULL_FIELD", f"整批股票字段 {fld} 全部缺失，拒绝计算", [fld])

    # 预计算 mom_rank 截面排名
    rank_maps: Dict[int, Dict[str, Tuple[int, float, int]]] = {}
    for c in conditions:
        if c["field"] == "mom_rank":
            w = int(c.get("window", 20))
            mfield = "mom20" if w <= 30 else "mom60"
            if w not in rank_maps:
                valid_list = [
                    (str(s["code"]), float(s[mfield]))
                    for s in eligible_stocks
                    if is_finite_number(s.get(mfield))
                ]
                if not valid_list:
                    raise ValidationError("ALL_NULL_FIELD", f"动量字段 {mfield} 在 {as_of_date} 全部缺失（窗口不足）", [mfield])
                valid_list.sort(key=lambda x: (-x[1], x[0]))
                rank_maps[w] = {code: (i + 1, val, len(valid_list)) for i, (code, val) in enumerate(valid_list)}

    # 1) 执行策略条件过滤（全部 AND）
    after_conditions: List[Tuple[Dict[str, Any], List[Dict[str, Any]]]] = []
    for s in eligible_stocks:
        code = str(s["code"])
        name = str(s.get("name", code))
        evidences: List[Dict[str, Any]] = []
        passed = True
        fail_reason = ""

        for c in conditions:
            fld = c["field"]
            op = c["op"]
            target = c.get("value")
            spec = SUPPORTED_FIELDS[fld]

            if fld == "exclude_st":
                ok = "ST" not in name.upper()
                if not ok:
                    passed = False
                    fail_reason = "ST 股剔除"
                    break
                evidences.append({"rule": fld, "op": op, "value": name, "passed": True, "detail": "非 ST 股"})
            elif fld == "exclude_subnew":
                ld = s.get("listDate")
                if not isinstance(ld, str) or len(ld) != 10:
                    passed = False
                    fail_reason = "缺少上市日期"
                    break
                days = (datetime.strptime(as_of_date, "%Y-%m-%d") - datetime.strptime(ld, "%Y-%m-%d")).days
                if days < 365:
                    passed = False
                    fail_reason = f"上市仅 {days} 天（次新股）"
                    break
                evidences.append({"rule": fld, "op": op, "value": days, "passed": True, "detail": f"上市 {days} 天 ≥ 365"})
            elif fld == "list_years":
                ld = s.get("listDate")
                if not isinstance(ld, str) or len(ld) != 10:
                    passed = False
                    fail_reason = "缺少上市日期"
                    break
                yrs = (datetime.strptime(as_of_date, "%Y-%m-%d") - datetime.strptime(ld, "%Y-%m-%d")).days / 365.0
                if not compare_numeric(yrs, op, target):
                    passed = False
                    fail_reason = f"上市年限 {yrs:.2f} 年不满足 {op} {target}"
                    break
                evidences.append({"rule": fld, "op": op, "value": round(yrs, 2), "passed": True, "detail": f"上市 {yrs:.1f} 年"})
            elif fld == "ocf_4q":
                ok_cf, err_cf = resolve_pit_cashflow_4q(s, as_of_date, strict_pit)
                if not ok_cf:
                    passed = False
                    fail_reason = err_cf or "现金流不满足"
                    break
                evidences.append({"rule": fld, "op": op, "value": True, "passed": True, "detail": "连续四季度经营现金流为正"})
            elif fld == "above_ma":
                flag = s.get("aboveMa20")
                if flag is None:
                    passed = False
                    fail_reason = "均线窗口不足"
                    break
                ok = bool(flag)
                if not ok:
                    passed = False
                    fail_reason = "未站上 20 日均线"
                    break
                evidences.append({"rule": fld, "op": op, "value": True, "passed": True, "detail": "收盘价站上 20 日均线"})
            elif fld == "industry":
                ind = str(s.get("industry", ""))
                ok = str(target).lower() in ind.lower() if op == "contains" else ind.lower() == str(target).lower()
                if not ok:
                    passed = False
                    fail_reason = f"行业 {ind} 不匹配 {target}"
                    break
                evidences.append({"rule": fld, "op": op, "value": ind, "passed": True, "detail": f"行业匹配 {ind}"})
            elif fld == "mom_rank":
                w = int(c.get("window", 20))
                info = rank_maps[w].get(code)
                if info is None:
                    passed = False
                    fail_reason = f"近 {w} 日动量窗口不足"
                    break
                rank_pos, mval, total_n = info
                cutoff = math.ceil(total_n * float(target) / 100.0)
                if rank_pos > cutoff:
                    passed = False
                    fail_reason = f"近 {w} 日动量排名 {rank_pos}/{total_n} 未进前 {target}%"
                    break
                evidences.append({
                    "rule": fld,
                    "op": op,
                    "value": round(mval, 4),
                    "rank": rank_pos,
                    "total": total_n,
                    "threshold": target,
                    "window": w,
                    "passed": True,
                    "detail": f"近 {w} 日动量 {mval:.2f}%（排名 {rank_pos}/{total_n}，前 {target}%）",
                })
            elif fld == "mom_range":
                w = int(c.get("window", 20))
                mfield = "mom20" if w <= 30 else "mom60"
                raw = s.get(mfield)
                if not is_finite_number(raw):
                    passed = False
                    fail_reason = f"近 {w} 日动量缺失"
                    break
                if not compare_numeric(float(raw), "between", target):
                    passed = False
                    fail_reason = f"近 {w} 日动量 {float(raw):.2f}% 不在区间 {target}"
                    break
                evidences.append({"rule": fld, "op": op, "value": round(float(raw), 4), "window": w, "passed": True, "detail": f"近 {w} 日动量 {float(raw):.2f}%"})
            else:
                # 通用数值字段
                if spec.get("pit_type") == "financial":
                    val, err = resolve_pit_financial(s, fld, as_of_date, strict_pit)
                else:
                    raw = s.get(fld)
                    val, err = (float(raw), None) if is_finite_number(raw) else (None, f"{fld} 缺失")
                if val is None:
                    passed = False
                    fail_reason = err or f"{fld} 缺失"
                    break
                if spec.get("positive_only") and val <= 0:
                    passed = False
                    fail_reason = f"{fld}={val} 非正值"
                    break
                if not compare_numeric(val, op, target):
                    passed = False
                    fail_reason = f"{fld}={val} 不满足 {op} {target}"
                    break
                evidences.append({
                    "rule": fld,
                    "op": op,
                    "value": round(val, 4),
                    "threshold": target,
                    "passed": True,
                    "detail": f"{fld}={val:.2f} 满足 {op} {target}",
                })

        if passed:
            after_conditions.append((s, evidences))
        else:
            excluded_records.append({"code": code, "name": name, "reason": fail_reason})

    # 2) R02: 因子规则截面排名与交集（在 eligible_stocks 全范围计算截面排名，稳定排序同分按 code 升序）
    factor_rank_info: Dict[str, Dict[str, Tuple[int, float, int, int]]] = {}
    for f in factors:
        fid = f["id"]
        rule = f["rule"]
        fld = rule["field"]
        direction = rule["dir"]
        top_pct = float(rule["topPct"])

        valid_entries: List[Tuple[str, float]] = []
        for s in eligible_stocks:
            code = str(s["code"])
            if fld in ("pe", "pb", "roe"):
                val, _ = resolve_pit_financial(s, fld, as_of_date, strict_pit)
            else:
                raw = s.get(fld)
                val = float(raw) if is_finite_number(raw) else None
            if val is None:
                continue
            if fld in ("pe", "pb") and val <= 0:
                continue
            valid_entries.append((code, val))

        if not valid_entries:
            raise ValidationError("ALL_NULL_FACTOR", f"因子 {fid}（{fld}）在 {as_of_date} 无有效值", [fid])

        # R02: 按方向排序，同分按代码升序稳定排序
        if direction == "asc":
            valid_entries.sort(key=lambda x: (x[1], x[0]))
        else:
            valid_entries.sort(key=lambda x: (-x[1], x[0]))

        total_valid = len(valid_entries)
        cutoff = math.ceil(total_valid * top_pct / 100.0)
        factor_rank_info[fid] = {
            code: (rank_i + 1, val, cutoff, total_valid)
            for rank_i, (code, val) in enumerate(valid_entries)
        }

    final_candidates: List[Dict[str, Any]] = []
    for s, evidences in after_conditions:
        code = str(s["code"])
        name = str(s.get("name", code))
        factor_scores: Dict[str, float] = {}
        factor_ranks: Dict[str, int] = {}
        ok_all = True
        fail_reason = ""

        for f in factors:
            fid = f["id"]
            fname = f.get("name", fid)
            rule = f["rule"]
            info = factor_rank_info[fid].get(code)
            if info is None:
                ok_all = False
                fail_reason = f"因子 {fname}（{rule['field']}）缺失或窗口不足"
                break
            rank_pos, val, cutoff, total_valid = info
            if rank_pos > cutoff:
                ok_all = False
                fail_reason = f"因子 {fname} 排名 {rank_pos}/{total_valid} 未进前 {rule['topPct']}%（阈值名次 {cutoff}）"
                break
            factor_scores[fid] = round(val, 4)
            factor_ranks[fid] = rank_pos
            evidences.append({
                "rule": fid,
                "field": rule["field"],
                "dir": rule["dir"],
                "value": round(val, 4),
                "rank": rank_pos,
                "cutoff": cutoff,
                "total": total_valid,
                "topPct": rule["topPct"],
                "passed": True,
                "detail": f"因子「{fname}」{rule['field']}={val:.2f}（排名 {rank_pos}/{total_valid}，前 {rule['topPct']}%）",
            })

        if ok_all:
            final_candidates.append({
                "code": code,
                "name": name,
                "asOfDate": as_of_date,
                "factorScores": factor_scores,
                "factorRanks": factor_ranks,
                "evidences": evidences,
                "reasons": [e["detail"] for e in evidences],
                "_stock": s,
            })
        else:
            excluded_records.append({"code": code, "name": name, "reason": fail_reason})

    # R02: 显式排序（默认按股票代码升序；禁止暗用 aiScore 或未声明公式排序）
    if sort_spec and sort_spec.get("field"):
        sf = sort_spec["field"]
        sdir = sort_spec.get("dir", "asc")
        def sort_key(item: Dict[str, Any]) -> Tuple[Any, str]:
            v = item["_stock"].get(sf)
            if not is_finite_number(v):
                return (float("inf") if sdir == "asc" else float("-inf"), item["code"])
            return (float(v) if sdir == "asc" else -float(v), item["code"])
        final_candidates.sort(key=sort_key)
    else:
        final_candidates.sort(key=lambda x: x["code"])

    total_matched = len(final_candidates)
    if top_n is not None:
        final_candidates = final_candidates[: int(top_n)]

    for i, item in enumerate(final_candidates):
        item["rank"] = i + 1
        item.pop("_stock", None)

    return {
        "asOfDate": as_of_date,
        "engineVersion": ENGINE_VERSION,
        "totalUniverse": len(universe),
        "eligibleCount": len(eligible_stocks),
        "totalMatched": total_matched,
        "topN": top_n,
        "candidates": final_candidates,
        "excludedCount": len(excluded_records),
        "excludedSample": excluded_records[:50],
    }


# ═══════════════════════════════════════════════════════════════
# R04 + R05: 权威事件驱动回测与资金账本
# ═══════════════════════════════════════════════════════════════

def is_rebalance_day(cur_date: str, prev_date: Optional[str], freq: str) -> bool:
    if prev_date is None:
        return True
    if freq == "daily":
        return cur_date != prev_date
    if freq == "monthly":
        return cur_date[:7] != prev_date[:7]
    if freq == "weekly":
        c_iso = datetime.strptime(cur_date, "%Y-%m-%d").isocalendar()
        p_iso = datetime.strptime(prev_date, "%Y-%m-%d").isocalendar()
        return (c_iso[0], c_iso[1]) != (p_iso[0], p_iso[1])
    raise ValidationError("INVALID_REBALANCE", f"不支持的调仓频率: {freq}", ["rebalance"])


def get_bar_price(kl: Optional[Dict[str, Any]], date_str: str, field: str) -> Optional[float]:
    if not kl:
        return None
    dates = kl.get("dates") or []
    arr = kl.get(field)
    if not isinstance(arr, list) or len(arr) != len(dates):
        return None
    idx = bisect.bisect_left(dates, date_str)
    if idx < len(dates) and dates[idx] == date_str:
        v = arr[idx]
        if is_finite_number(v) and float(v) > 0:
            return float(v)
    return None


def compute_performance_metrics(
    nav_rows: List[Dict[str, Any]],
    rebalance_navs: List[float],
    total_traded_gross: float,
    avg_nav: float,
) -> Dict[str, Any]:
    """R05 统一绩效指标计算（允许空基准/零波动返回 None）"""
    if len(nav_rows) < 2:
        return {
            "totalReturn": None,
            "annualReturn": None,
            "maxDrawdown": None,
            "sharpe": None,
            "winRate": None,
            "turnover": None,
            "tradeDays": len(nav_rows),
        }

    start_nav = float(nav_rows[0]["nav"])
    end_nav = float(nav_rows[-1]["nav"])
    if start_nav <= 0:
        raise ValidationError("INVALID_NAV", "初始净值必须大于 0", ["capital"])

    total_ret = (end_nav / start_nav - 1.0) * 100.0
    n_ret_days = len(nav_rows) - 1
    annual_ret = ((end_nav / start_nav) ** (252.0 / n_ret_days) - 1.0) * 100.0 if n_ret_days > 0 else None

    peak = start_nav
    max_dd = 0.0
    for row in nav_rows:
        v = float(row["nav"])
        if v > peak:
            peak = v
        dd = (v / peak - 1.0) * 100.0
        if dd < max_dd:
            max_dd = dd

    daily_rets = [
        float(nav_rows[i]["nav"]) / float(nav_rows[i - 1]["nav"]) - 1.0
        for i in range(1, len(nav_rows))
        if float(nav_rows[i - 1]["nav"]) > 0
    ]
    sharpe: Optional[float] = None
    if len(daily_rets) >= 2:
        mean_r = sum(daily_rets) / len(daily_rets)
        var_r = sum((r - mean_r) ** 2 for r in daily_rets) / (len(daily_rets) - 1)  # 样本标准差
        std_r = math.sqrt(var_r)
        if std_r > 1e-12:
            sharpe = round((mean_r / std_r) * math.sqrt(252.0), 4)

    win_rate: Optional[float] = None
    if len(rebalance_navs) >= 2:
        wins = sum(1 for i in range(1, len(rebalance_navs)) if rebalance_navs[i] > rebalance_navs[i - 1])
        win_rate = round((wins / (len(rebalance_navs) - 1)) * 100.0, 2)

    years = n_ret_days / 252.0
    turnover: Optional[float] = None
    if avg_nav > 0 and years > 0:
        # R05: 实际成交金额 / 当期组合净值，双边年化口径
        turnover = round((total_traded_gross / avg_nav / years) * 100.0, 2)

    return {
        "totalReturn": round(total_ret, 4),
        "annualReturn": round(annual_ret, 4) if annual_ret is not None else None,
        "maxDrawdown": round(max_dd, 4),
        "sharpe": sharpe,
        "winRate": win_rate,
        "turnover": turnover,
        "tradeDays": len(nav_rows),
    }


def run_backtest_v3(
    config: Dict[str, Any],
    universe: List[Dict[str, Any]],
    klines: Dict[str, Dict[str, Any]],
    benchmark_series: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    """
    R04 + R05 权威事件驱动回测引擎：
    - 严格校验 capital / topN / startDate / endDate / rebalance / 费率参数
    - 每日顺序：执行前一日待成交订单（次日开盘价）→ 当日收盘估值 → 若为调仓日生成次日目标订单
    - 区间最后一天生成的信号标记为 unexecuted_end_of_range，不产生成交
    """
    start_date = validate_date_str(config.get("startDate"), "startDate")
    end_date = validate_date_str(config.get("endDate"), "endDate")
    if start_date > end_date:
        raise ValidationError("INVALID_DATE_RANGE", f"开始日期 {start_date} 晚于结束日期 {end_date}", ["startDate", "endDate"])

    capital = config.get("capital")
    if not is_finite_number(capital) or float(capital) <= 0:
        raise ValidationError("INVALID_CAPITAL", f"初始资金必须为正数: {capital}", ["capital"])
    capital = float(capital)

    top_n = config.get("topN", 25)
    if not is_finite_number(top_n) or int(top_n) < 1:
        raise ValidationError("INVALID_TOP_N", f"topN 必须为正整数: {top_n}", ["topN"])
    top_n = int(top_n)

    rebalance = config.get("rebalance", "monthly")
    if rebalance not in ("daily", "weekly", "monthly"):
        raise ValidationError("INVALID_REBALANCE", f"不支持的调仓频率: {rebalance}", ["rebalance"])

    mode = config.get("mode", "trade_sim")
    if mode not in ("fixed_replay", "rolling_rescreen", "trade_sim"):
        raise ValidationError("INVALID_MODE", f"不支持的回测模式: {mode}", ["mode"])

    commission_rate = float(config.get("commissionRate", 0.00025))
    min_commission = float(config.get("minCommission", 5.0))
    stamp_tax_rate = float(config.get("stampTaxRate", 0.0005))
    slippage_rate = float(config.get("slippageRate", 0.001))
    if any(x < 0 or not math.isfinite(x) for x in (commission_rate, min_commission, stamp_tax_rate, slippage_rate)):
        raise ValidationError("INVALID_FEE_CONFIG", "费用与滑点参数不能为负数", ["fees"])

    conditions = config.get("conditions") or []
    factors = config.get("factors") or []
    explicit_codes = config.get("codes") or []
    strict_pit = bool(config.get("strictPit", mode == "rolling_rescreen"))
    sort_spec = config.get("sort")

    # 收集交易日（从所有相关 K 线日期并集）
    all_dates_set = set()
    for kl in klines.values():
        for d in kl.get("dates") or []:
            if start_date <= d <= end_date:
                all_dates_set.add(d)
    trade_dates = sorted(all_dates_set)
    if len(trade_dates) < 2:
        raise ValidationError("INSUFFICIENT_TRADE_DAYS", f"区间 {start_date}~{end_date} 有效交易日不足（仅 {len(trade_dates)} 天，至少需 2 天）", ["startDate", "endDate"])

    # 若为固定池/交易仿真且给了显式代码，校验非空
    if mode in ("fixed_replay", "trade_sim") and not explicit_codes and not conditions and not factors:
        raise ValidationError("EMPTY_POOL", "未提供候选股票池或策略/因子条件", ["codes"])

    # 校验基准指数（R05: 缺失基准时显示不可比较，绝不用全 1 曲线！）
    bench_map: Dict[str, float] = {}
    if isinstance(benchmark_series, list):
        for row in benchmark_series:
            if isinstance(row, dict) and isinstance(row.get("date"), str) and is_finite_number(row.get("close")) and float(row["close"]) > 0:
                bench_map[row["date"]] = float(row["close"])
    bench_base: Optional[float] = None
    for d in trade_dates:
        if d in bench_map:
            bench_base = bench_map[d]
            break

    cash = capital
    positions: Dict[str, int] = {}
    last_valid_close: Dict[str, float] = {}
    nav_rows: List[Dict[str, Any]] = []
    trades: List[Dict[str, Any]] = []
    unfilled: List[Dict[str, Any]] = []
    periods: List[Dict[str, Any]] = []
    rebalance_navs: List[float] = []
    total_traded_gross = 0.0

    # pending_target: {"signalDate": str, "targetCodes": List[str]}
    pending_target: Optional[Dict[str, Any]] = None
    prev_date: Optional[str] = None
    by_code_name = {str(s["code"]): str(s.get("name", s["code"])) for s in universe}

    for day_idx, date_str in enumerate(trade_dates):
        # ── Step 1: 执行上一交易日收盘生成的待成交目标（当日开盘价成交，先卖后买）──
        if pending_target is not None:
            sig_date = pending_target["signalDate"]
            target_codes: List[str] = pending_target["targetCodes"]
            pending_target = None

            # 1a. 先卖：清仓不在 target_codes 中的持仓，或减仓超额持仓
            # 先估算开盘可用净值用于目标股数计算
            est_open_equity = cash
            open_prices: Dict[str, Optional[float]] = {}
            for code in set(list(positions.keys()) + target_codes):
                opx = get_bar_price(klines.get(code), date_str, "opens")
                open_prices[code] = opx
                if code in positions and positions[code] > 0:
                    val_px = opx if opx is not None else last_valid_close.get(code, 0.0)
                    est_open_equity += positions[code] * val_px

            n_target = len(target_codes)
            per_budget = (est_open_equity / n_target) if n_target > 0 else 0.0
            desired_shares: Dict[str, int] = {}
            for code in target_codes:
                opx = open_prices.get(code)
                if opx is None:
                    desired_shares[code] = positions.get(code, 0)
                else:
                    buy_fill = opx * (1.0 + slippage_rate)
                    # 按 100 股整手向下取整
                    qty = int(per_budget / buy_fill // 100) * 100
                    desired_shares[code] = max(0, qty)

            # 卖出（不在目标池或超额部分）
            for code in sorted(list(positions.keys())):
                held = positions.get(code, 0)
                if held <= 0:
                    continue
                want = desired_shares.get(code, 0)
                sell_qty = held - want
                if sell_qty <= 0:
                    continue
                opx = open_prices.get(code)
                if opx is None:
                    unfilled.append({
                        "signalDate": sig_date,
                        "tradeDate": date_str,
                        "code": code,
                        "side": "sell",
                        "qty": sell_qty,
                        "reason": "MISSING_OPEN_PRICE",
                    })
                    continue
                fill_px = opx * (1.0 - slippage_rate)
                gross = fill_px * sell_qty
                fee = max(min_commission, gross * commission_rate) if (commission_rate > 0 or min_commission > 0) else 0.0
                tax = gross * stamp_tax_rate
                net_proceeds = gross - fee - tax
                cash += net_proceeds
                positions[code] = held - sell_qty
                if positions[code] == 0:
                    del positions[code]
                total_traded_gross += gross
                trades.append({
                    "signalDate": sig_date,
                    "tradeDate": date_str,
                    "code": code,
                    "name": by_code_name.get(code, code),
                    "side": "sell",
                    "qty": sell_qty,
                    "price": round(fill_px, 4),
                    "gross": round(gross, 2),
                    "fee": round(fee, 2),
                    "tax": round(tax, 2),
                    "slippage": round((opx - fill_px) * sell_qty, 2),
                    "reason": "rebalance_sell",
                })

            # 1b. 后买（仅买整手 100 股，严禁透支负现金）
            buy_candidates = [c for c in target_codes if desired_shares.get(c, 0) > positions.get(c, 0)]
            for code in target_codes:
                opx = open_prices.get(code)
                if opx is None:
                    if code not in positions:
                        unfilled.append({
                            "signalDate": sig_date,
                            "tradeDate": date_str,
                            "code": code,
                            "side": "buy",
                            "qty": 0,
                            "reason": "MISSING_OPEN_PRICE",
                        })
                    continue
                want = desired_shares.get(code, 0)
                held = positions.get(code, 0)
                buy_qty = ((want - held) // 100) * 100
                if buy_qty < 100:
                    continue
                fill_px = opx * (1.0 + slippage_rate)
                # 若现金不足则按 100 股递减直到不透支
                while buy_qty >= 100:
                    gross = fill_px * buy_qty
                    fee = max(min_commission, gross * commission_rate) if (commission_rate > 0 or min_commission > 0) else 0.0
                    if gross + fee <= cash + 1e-9:
                        break
                    buy_qty -= 100
                if buy_qty < 100:
                    unfilled.append({
                        "signalDate": sig_date,
                        "tradeDate": date_str,
                        "code": code,
                        "side": "buy",
                        "qty": want - held,
                        "reason": "INSUFFICIENT_CASH",
                    })
                    continue
                gross = fill_px * buy_qty
                fee = max(min_commission, gross * commission_rate) if (commission_rate > 0 or min_commission > 0) else 0.0
                cash -= (gross + fee)
                if abs(cash) < 1e-9:
                    cash = 0.0
                positions[code] = held + buy_qty
                total_traded_gross += gross
                trades.append({
                    "signalDate": sig_date,
                    "tradeDate": date_str,
                    "code": code,
                    "name": by_code_name.get(code, code),
                    "side": "buy",
                    "qty": buy_qty,
                    "price": round(fill_px, 4),
                    "gross": round(gross, 2),
                    "fee": round(fee, 2),
                    "tax": 0.0,
                    "slippage": round((fill_px - opx) * buy_qty, 2),
                    "reason": "rebalance_buy",
                })
            _ = buy_candidates

        # ── Step 2: 当日收盘估值（持仓缺收盘价时沿用最近有效价并标记 stalePrice，绝不按 0 清零）──
        pos_val = 0.0
        stale_codes: List[str] = []
        for code, shares in positions.items():
            if shares <= 0:
                continue
            cpx = get_bar_price(klines.get(code), date_str, "closes")
            if cpx is not None:
                last_valid_close[code] = cpx
                pos_val += shares * cpx
            else:
                prev_px = last_valid_close.get(code)
                if prev_px is None:
                    raise ValidationError("MISSING_VALUATION_PRICE", f"持仓 {code} 在 {date_str} 既无当日收盘价也无历史有效估值价", [code])
                pos_val += shares * prev_px
                stale_codes.append(code)

        # 同时刷新非持仓的已知收盘价
        for code in explicit_codes:
            cpx = get_bar_price(klines.get(code), date_str, "closes")
            if cpx is not None:
                last_valid_close[code] = cpx

        total_nav = cash + pos_val
        bench_nav: Optional[float] = None
        if bench_base is not None and date_str in bench_map:
            bench_nav = round(bench_map[date_str] / bench_base, 6)

        nav_rows.append({
            "date": date_str,
            "cash": round(cash, 2),
            "positionValue": round(pos_val, 2),
            "nav": round(total_nav, 2),
            "navNorm": round(total_nav / capital, 6),
            "benchmark": bench_nav,
            "staleValuationCodes": stale_codes,
        })

        # ── Step 3: 若为调仓日，在当日收盘生成次日目标组合 ──
        if is_rebalance_day(date_str, prev_date, rebalance):
            rebalance_navs.append(total_nav)
            if mode == "rolling_rescreen":
                scr = run_screening_v3(
                    universe=universe,
                    conditions=conditions,
                    factors=factors,
                    as_of_date=date_str,
                    klines=klines,
                    strict_pit=strict_pit,
                    sort_spec=sort_spec,
                    top_n=top_n,
                )
                target_codes = [c["code"] for c in scr["candidates"]]
                period_ev = scr["candidates"]
            else:
                if explicit_codes:
                    target_codes = list(explicit_codes)[:top_n]
                    period_ev = [{"code": c, "name": by_code_name.get(c, c), "reasons": ["固定候选快照"]} for c in target_codes]
                else:
                    scr = run_screening_v3(
                        universe=universe,
                        conditions=conditions,
                        factors=factors,
                        as_of_date=date_str,
                        klines=klines,
                        strict_pit=False,
                        sort_spec=sort_spec,
                        top_n=top_n,
                    )
                    target_codes = [c["code"] for c in scr["candidates"]]
                    period_ev = scr["candidates"]

            # 初始回测无候选阻断（R07: 滚动空池持现金，初始固定池空则拒绝）
            if day_idx == 0 and len(target_codes) == 0 and mode != "rolling_rescreen":
                raise ValidationError("EMPTY_CANDIDATES", "初始调仓日候选池为空，无法执行回测", ["codes"])

            periods.append({
                "period": f"{date_str} 第{len(periods) + 1}期",
                "date": date_str,
                "picks": [by_code_name.get(c, c) for c in target_codes],
                "codes": target_codes,
                "weight": round(100.0 / len(target_codes), 2) if target_codes else 0.0,
                "evidences": period_ev,
            })

            # R04: 最后一天生成的信号区间内无下一交易日，标记未执行，不计成交
            if day_idx == len(trade_dates) - 1:
                for c in target_codes:
                    unfilled.append({
                        "signalDate": date_str,
                        "tradeDate": None,
                        "code": c,
                        "side": "buy",
                        "qty": 0,
                        "reason": "SIGNAL_AT_END_OF_RANGE",
                    })
            else:
                pending_target = {"signalDate": date_str, "targetCodes": target_codes}

        prev_date = date_str

    avg_nav = sum(r["nav"] for r in nav_rows) / len(nav_rows)
    metrics = compute_performance_metrics(nav_rows, rebalance_navs, total_traded_gross, avg_nav)

    credibility = (
        "fixed_replay"
        if mode == "fixed_replay"
        else ("rolling_pit" if strict_pit else "local_trade_sim")
    )

    return {
        "schemaVersion": "v3.0",
        "engineVersion": ENGINE_VERSION,
        "mode": mode,
        "credibility": credibility,
        "benchmarkAvailable": bench_base is not None,
        "config": {
            "startDate": start_date,
            "endDate": end_date,
            "rebalance": rebalance,
            "topN": top_n,
            "capital": capital,
            "commissionRate": commission_rate,
            "minCommission": min_commission,
            "stampTaxRate": stamp_tax_rate,
            "slippageRate": slippage_rate,
            "strictPit": strict_pit,
        },
        "metrics": metrics,
        "navHistory": nav_rows,
        "curve": [
            {"date": r["date"], "strategy": r["navNorm"], "benchmark": r["benchmark"]}
            for r in nav_rows
        ],
        "periods": periods,
        "trades": trades,
        "unfilledOrders": unfilled,
        "generatedAt": datetime.now().isoformat(),
    }


# ═══════════════════════════════════════════════════════════════
# R06: 快照冻结与完整性复现校验
# ═══════════════════════════════════════════════════════════════

def freeze_snapshot(source_dir: Path, snapshot_dir: Path, files: List[str], metadata: Dict[str, Any]) -> Dict[str, Any]:
    """将参与计算的数据文件复制到快照目录并计算 SHA-256 清单。"""
    snapshot_dir.mkdir(parents=True, exist_ok=True)
    manifest_files: Dict[str, Dict[str, Any]] = {}
    for rel in files:
        src = source_dir / rel
        if not src.is_file():
            raise ValidationError("MISSING_SOURCE_FILE", f"源文件不存在: {rel}", [rel])
        dst = snapshot_dir / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, dst)
        manifest_files[rel] = {
            "sha256": sha256_file(dst),
            "size": dst.stat().st_size,
        }
    manifest = {
        "schemaVersion": "v3.0",
        "snapshotId": snapshot_dir.name,
        "createdAt": datetime.now().isoformat(),
        "metadata": metadata,
        "files": manifest_files,
    }
    manifest_path = snapshot_dir / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    return manifest


def verify_snapshot(snapshot_dir: Path) -> Dict[str, Any]:
    """校验归档快照的每个文件是否存在且 SHA-256 匹配；缺失或篡改直接抛 ValidationError。"""
    manifest_path = snapshot_dir / "manifest.json"
    if not manifest_path.is_file():
        raise ValidationError("SNAPSHOT_MANIFEST_MISSING", f"快照清单缺失: {snapshot_dir.name}", ["manifest.json"])
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    files = manifest.get("files") or {}
    broken: List[str] = []
    for rel, info in files.items():
        fp = snapshot_dir / rel
        if not fp.is_file():
            broken.append(f"{rel}（文件缺失）")
            continue
        actual_hash = sha256_file(fp)
        if actual_hash != info.get("sha256"):
            broken.append(f"{rel}（哈希不匹配）")
    if broken:
        raise ValidationError("SNAPSHOT_CORRUPTED", f"归档快照不完整或已变动: {', '.join(broken)}", broken)
    return manifest


# ═══════════════════════════════════════════════════════════════
# CLI 入口（供 Vite V3 API 与自动化验收脚本调用）
# ═══════════════════════════════════════════════════════════════

def main() -> int:
    parser = argparse.ArgumentParser(description="AlphaMind V3 Authoritative Engine")
    parser.add_argument("--config-file", required=True, help="完整 JSON 配置文件路径")
    parser.add_argument("--output-file", required=True, help="原子输出产物 JSON 路径")
    parser.add_argument("--data-dir", required=True, help="数据根目录（或冻结快照目录）")
    parser.add_argument("--verify-snapshot", action="store_true", help="执行前校验快照 manifest.json 哈希")
    args = parser.parse_args()

    try:
        cfg_path = Path(args.config_file)
        data_dir = Path(args.data_dir)
        out_path = Path(args.output_file)

        if args.verify_snapshot:
            verify_snapshot(data_dir)

        cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
        universe = json.loads((data_dir / "universe.json").read_text(encoding="utf-8"))

        # 按需加载 K 线（若配置了 codes 仅加载相关 K 线，否则加载 kline 目录下全部）
        klines: Dict[str, Dict[str, Any]] = {}
        kline_dir = data_dir / "kline"
        if kline_dir.is_dir():
            target_codes = set(cfg.get("codes") or [])
            for fp in kline_dir.glob("*.json"):
                code = fp.stem
                if target_codes and code not in target_codes and cfg.get("mode") != "rolling_rescreen":
                    continue
                try:
                    klines[code] = json.loads(fp.read_text(encoding="utf-8"))
                except Exception:
                    continue

        bench_series = None
        indices_path = data_dir / "indices.json"
        if indices_path.is_file():
            idx_data = json.loads(indices_path.read_text(encoding="utf-8"))
            series_list = idx_data.get("series") or []
            hs300 = next((s for s in series_list if s.get("code") == "sh000300"), series_list[0] if series_list else None)
            if hs300:
                bench_series = hs300.get("series")

        action = cfg.get("action", "backtest")
        if action == "screen":
            result = run_screening_v3(
                universe=universe,
                conditions=cfg.get("conditions") or [],
                factors=cfg.get("factors") or [],
                as_of_date=cfg.get("asOfDate", datetime.now().strftime("%Y-%m-%d")),
                klines=klines if klines else None,
                strict_pit=bool(cfg.get("strictPit", False)),
                sort_spec=cfg.get("sort"),
                top_n=cfg.get("topN"),
            )
        else:
            result = run_backtest_v3(cfg, universe, klines, benchmark_series=bench_series)

        result["runId"] = cfg.get("runId")
        result["taskId"] = cfg.get("taskId")
        result["snapshotId"] = cfg.get("snapshotId")
        result["configHash"] = cfg.get("configHash") or sha256_json(cfg)

        out_path.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = out_path.with_suffix(".json.tmp")
        tmp_path.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp_path.replace(out_path)
        print(f"V3_OK:{out_path.name}", flush=True)
        return 0
    except ValidationError as ve:
        err_payload = {"ok": False, "errorCode": ve.code, "error": ve.message, "fields": ve.fields}
        print(json.dumps(err_payload, ensure_ascii=False), file=sys.stderr, flush=True)
        return 2
    except Exception as exc:
        err_payload = {"ok": False, "errorCode": "ENGINE_ERROR", "error": str(exc)}
        print(json.dumps(err_payload, ensure_ascii=False), file=sys.stderr, flush=True)
        return 1


if __name__ == "__main__":
    sys.exit(main())
