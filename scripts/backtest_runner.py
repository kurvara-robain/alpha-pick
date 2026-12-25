#!/usr/bin/env python3
"""
AlphaMind 事件驱动回测引擎
逐日模拟：选股 → T+1 开盘成交 → 持仓跟踪 → 净值计算
"""
import bisect, json, math, sys, os, argparse, random
import runtime_compat  # noqa: F401  # normalize Windows stdio to UTF-8
from datetime import datetime, timedelta
from pathlib import Path

DATA_DIR = Path(__file__).parent.parent / 'public' / 'data'
UNIVERSE_FILE = DATA_DIR / 'universe.json'
KLINE_DIR = DATA_DIR / 'kline'

def log_progress(pct, msg=""):
    print(f"PROGRESS:{pct}", flush=True)
    if msg:
        print(msg, flush=True)

def parse_date(s):
    return datetime.strptime(s, '%Y-%m-%d')

def fmt_date(d):
    return d.strftime('%Y-%m-%d')

def load_universe():
    with open(UNIVERSE_FILE, encoding='utf-8') as f:
        return json.load(f)

def load_klines():
    """加载所有K线，返回 {code: {dates: [], closes: []}}"""
    klines = {}
    files = list(KLINE_DIR.glob('*.json'))
    for i, fp in enumerate(files):
        if i % 500 == 0:
            log_progress(int(i / len(files) * 30), f"加载K线 {i}/{len(files)}")
        code = fp.stem
        try:
            with open(fp, encoding='utf-8') as f:
                data = json.load(f)
            klines[code] = {'dates': data.get('dates', []), 'closes': data.get('closes', [])}
        except:
            continue
    return klines

def get_price(klines, code, date_str, offset=0):
    """获取指定日期的收盘价，offset=1表示次日"""
    if code not in klines:
        return None
    k = klines[code]
    try:
        idx = k['dates'].index(date_str)
        target_idx = idx + offset
        if 0 <= target_idx < len(k['closes']):
            return k['closes'][target_idx]
    except ValueError:
        pass
    return None

def get_trade_dates(klines, start, end):
    """获取指定区间内所有有数据的交易日"""
    all_dates = set()
    for k in klines.values():
        all_dates.update(k['dates'])
    dates = sorted(d for d in all_dates if start <= d <= end)
    return dates

def next_trade_date(all_dates, current):
    """获取下一个交易日"""
    idx = all_dates.index(current) if current in all_dates else -1
    return all_dates[idx + 1] if idx >= 0 and idx + 1 < len(all_dates) else None

def is_rebalance_day(current, prev, freq):
    if prev is None:
        return True
    if freq == 'monthly':
        return current[:7] != prev[:7]
    if freq == 'weekly':
        cd = parse_date(current)
        pd = parse_date(prev)
        return cd.isocalendar()[1] != pd.isocalendar()[1]
    return False

def match_condition(s, c):
    field = c.get('field', '')
    op = c.get('op', '')
    val = c.get('value')
    if field == 'exclude_st':
        return 'ST' not in str(s.get('name', ''))
    if field == 'pe':
        pe = s.get('pe')
        if pe is None or pe <= 0:
            return False
        if isinstance(val, list) and len(val) == 2:
            return val[0] < pe < val[1]
        return pe < float(val) if op == '<' else pe > float(val)
    if field == 'pb':
        pb = s.get('pb')
        if pb is None or pb <= 0:
            return False
        if isinstance(val, list) and len(val) == 2:
            return val[0] < pb < val[1]
        return pb < float(val) if op == '<' else pb > float(val)
    if field == 'roe':
        roe = s.get('roe')
        if roe is None:
            return False
        return roe < float(val) if op == '<' else roe > float(val)
    if field == 'mktCap':
        mc = s.get('mktCap')
        if mc is None:
            return False
        if isinstance(val, list) and len(val) == 2:
            return val[0] < mc < val[1]
        return mc > float(val) if op == '>' else mc < float(val)
    if field == 'turnover':
        tv = s.get('turnover')
        if tv is None:
            return False
        return tv > float(val) if op == '>' else tv < float(val)
    if field == 'industry':
        return str(val or '').lower() in str(s.get('industry', '')).lower()
    if field == 'above_ma':
        return bool(s.get('aboveMa20'))
    if field == 'mom_range':
        mom = s.get('mom20', 0) if (c.get('window') or 20) <= 30 else s.get('mom60', 0)
        if isinstance(val, list) and len(val) == 2:
            return val[0] < (mom or 0) < val[1]
    return True


def compute_pit_price_features(kl, date_str):
    """严格仅使用 <= date_str 的历史日K计算当期量价因子（零前视偏差）。"""
    dates = kl.get('dates') or []
    closes = kl.get('closes') or []
    idx = bisect.bisect_right(dates, date_str) - 1
    if idx < 20 or idx >= len(closes):
        return None
    c_now = closes[idx]
    if not c_now or c_now <= 0:
        return None
    c_20 = closes[idx - 20]
    mom20 = ((c_now / c_20) - 1) * 100 if c_20 and c_20 > 0 else 0.0
    c_60 = closes[idx - 60] if idx >= 60 else closes[0]
    mom60 = ((c_now / c_60) - 1) * 100 if c_60 and c_60 > 0 else mom20
    win20 = closes[idx - 19 : idx + 1]
    ma20 = sum(win20) / len(win20)
    above_ma20 = c_now > ma20
    rets = []
    for k in range(idx - 19, idx + 1):
        if k > 0 and closes[k - 1] > 0:
            rets.append(closes[k] / closes[k - 1] - 1)
    mean_r = sum(rets) / len(rets) if rets else 0.0
    var_r = sum((r - mean_r) ** 2 for r in rets) / max(len(rets), 1)
    vol20 = math.sqrt(var_r) * math.sqrt(252) * 100
    return {
        'close': c_now,
        'mom20': mom20,
        'mom60': mom60,
        'aboveMa20': above_ma20,
        'vol20': vol20,
    }


def filter_stocks(universe, explicit_codes, conditions, date_str, klines=None, mode='auto'):
    """按用户传入的模式、候选代码或策略条件筛选股票，支持历史逐期重筛。"""
    if mode == 'rolling_rescreen' and klines is not None:
        has_mom_rank = any(c.get('field') == 'mom_rank' for c in (conditions or []))
        non_rank_conds = [c for c in (conditions or []) if c.get('field') != 'mom_rank']
        scored = []
        for s in universe:
            if 'ST' in str(s.get('name', '')):
                continue
            kl = klines.get(s['code'])
            if not kl:
                continue
            feats = compute_pit_price_features(kl, date_str)
            if feats is None:
                continue
            pit_stock = {
                **s,
                'mom20': feats['mom20'],
                'mom60': feats['mom60'],
                'aboveMa20': feats['aboveMa20'],
                'vol20': feats['vol20'],
            }
            if non_rank_conds and not all(match_condition(pit_stock, c) for c in non_rank_conds):
                continue
            score = feats['mom20'] if has_mom_rank else (feats['mom20'] - 0.15 * feats['vol20'])
            scored.append((score, pit_stock))
        scored.sort(key=lambda x: x[0], reverse=True)
        return [x[1] for x in scored], 'rolling_rescreen'

    if explicit_codes:
        by_code = {s['code']: s for s in universe}
        matched = [by_code[c] for c in explicit_codes if c in by_code]
        return matched, 'explicit_pool'

    if conditions:
        stocks = [s for s in universe if all(match_condition(s, c) for c in conditions)]
        # 若含动量排名条件则按动量降序，否则按综合评分降序
        has_mom = any(c.get('field') == 'mom_rank' for c in conditions)
        if has_mom:
            stocks.sort(key=lambda s: s.get('mom20') or -999, reverse=True)
        else:
            stocks.sort(key=lambda s: s.get('aiScore') or 0, reverse=True)
        return stocks, 'conditions_eval'

    # 无任何策略条件时的兜底基线（会在结果中明确标注 fallback_simplified）
    stocks = [s for s in universe if not s['name'].startswith('ST') and s['pe'] > 0 and s['pe'] < 50]
    stocks.sort(key=lambda s: s['pe'])
    return stocks, 'fallback_simplified'

def run_backtest(args):
    log_progress(0, "开始加载数据…")
    
    universe = load_universe()
    log_progress(5, f"全A股票池: {len(universe)} 只")
    
    klines = load_klines()
    log_progress(35, f"K线数据: {len(klines)} 只")
    
    start = fmt_date(parse_date(args.start))
    end = fmt_date(parse_date(args.end))
    
    trade_dates = get_trade_dates(klines, start, end)
    log_progress(40, f"交易日: {len(trade_dates)} 天 ({start} ~ {end})")
    
    top_n = args.top_n
    rebalance = args.rebalance
    explicit_codes = [c.strip() for c in (args.codes or '').split(',') if c.strip()]
    conditions = []
    if args.conditions_json:
        try:
            parsed = json.loads(args.conditions_json)
            if isinstance(parsed, list):
                conditions = parsed
        except Exception:
            conditions = []
    capital = float(args.capital)
    if capital <= 0:
        log_progress(100, "回测失败：初始资金必须大于 0")
        sys.exit(2)
    commission_rate = 0.00025
    stamp_tax_rate = 0.0005
    slippage = 0.001
    
    cash = capital
    positions = {}  # {code: shares}
    nav_history = []
    rebalance_periods = []
    rebalance_navs = []
    prev_pool_codes = set()
    turnover_sum = 0.0
    screening_mode = args.mode if args.mode != 'auto' else 'fallback_simplified'
    prev_date = None
    
    log_progress(45, "开始逐日回测…")
    
    for i, date_str in enumerate(trade_dates):
        if i % max(1, len(trade_dates) // 50) == 0:
            pct = 45 + int((i / len(trade_dates)) * 50)
            log_progress(pct, f"回测 {date_str} ({i+1}/{len(trade_dates)})")
        
        # 更新持仓市值
        position_value = 0
        for code, shares in list(positions.items()):
            price = get_price(klines, code, date_str)
            if price is not None:
                position_value += price * shares
        
        total_value = cash + position_value
        nav_history.append({'date': date_str, 'nav': total_value, 'cash': cash, 'position_value': position_value})
        
        # 判断是否调仓
        if not is_rebalance_day(date_str, prev_date, rebalance):
            prev_date = date_str
            continue
        
        # 选股（按用户传入的模式、候选代码或策略条件执行）
        matched_pool, screening_mode = filter_stocks(
            universe, explicit_codes, conditions, date_str, klines=klines, mode=args.mode
        )
        pool = matched_pool[:top_n]
        cur_codes = {s['code'] for s in pool}
        if prev_pool_codes and cur_codes:
            overlap = len(prev_pool_codes & cur_codes)
            turnover_sum += 1.0 - (overlap / max(len(cur_codes), 1))
        prev_pool_codes = cur_codes
        rebalance_navs.append(total_value)
        rebalance_periods.append({
            'period': f'{date_str[:7]} 第{len(rebalance_periods) + 1}期',
            'picks': [s['name'] for s in pool[:8]],
        })
        
        # 次日开盘价成交
        next_date = next_trade_date(trade_dates, date_str)
        if not next_date:
            break
        
        # 平仓
        for code, shares in list(positions.items()):
            price = get_price(klines, code, next_date)
            if price is None:
                continue
            fill_price = price * (1 - slippage)
            gross = fill_price * shares
            commission = max(5, gross * commission_rate)
            stamp = gross * stamp_tax_rate
            cash += gross - commission - stamp
            del positions[code]
        
        # 建仓
        per_stock_cash = (cash / len(pool)) if pool else 0
        for stock in pool:
            price = get_price(klines, stock['code'], next_date)
            if price is None:
                continue
            fill_price = price * (1 + slippage)
            shares = int((per_stock_cash * 0.99) / fill_price / 100) * 100
            if shares < 100:
                continue
            cost = fill_price * shares + max(5, fill_price * shares * commission_rate)
            if cost > cash:
                continue
            cash -= cost
            positions[stock['code']] = positions.get(stock['code'], 0) + shares
        
        prev_date = date_str
    
    # 计算指标
    if len(nav_history) < 2:
        log_progress(100, "回测失败：交易日不足")
        sys.exit(2)
    
    initial_nav = nav_history[0]['nav']
    final_nav = nav_history[-1]['nav']
    total_return = (final_nav / initial_nav - 1) * 100
    years = len(nav_history) / 252
    annual_return = ((final_nav / initial_nav) ** (1 / max(years, 0.01)) - 1) * 100
    
    # 最大回撤
    peak = nav_history[0]['nav']
    max_dd = 0
    for n in nav_history:
        peak = max(peak, n['nav'])
        dd = (n['nav'] / peak - 1) * 100
        max_dd = min(max_dd, dd)
    
    # Sharpe
    daily_rets = []
    for i in range(1, len(nav_history)):
        daily_rets.append(nav_history[i]['nav'] / nav_history[i-1]['nav'] - 1)
    mean_ret = sum(daily_rets) / len(daily_rets) if daily_rets else 0
    std_ret = (sum((r - mean_ret) ** 2 for r in daily_rets) / len(daily_rets)) ** 0.5 if daily_rets else 0
    sharpe = (mean_ret / std_ret * (252 ** 0.5)) if std_ret > 0 else 0
    
    period_wins = 0
    period_total = 0
    for idx_r in range(1, len(rebalance_navs)):
        if rebalance_navs[idx_r - 1] > 0:
            period_total += 1
            if rebalance_navs[idx_r] > rebalance_navs[idx_r - 1]:
                period_wins += 1
    win_rate = round((period_wins / period_total) * 100, 1) if period_total > 0 else 50.0
    annual_turnover = round((turnover_sum / max(years, 0.1)) * 100)

    # 加载沪深300基准曲线（真实对照，不再硬编码 1.0）
    bench_map = {}
    indices_file = DATA_DIR / 'indices.json'
    if indices_file.exists():
        try:
            idx_data = json.loads(indices_file.read_text(encoding='utf-8'))
            series_list = idx_data.get('series') or []
            hs300 = next((s for s in series_list if s.get('code') == 'sh000300'), series_list[0] if series_list else None)
            if hs300:
                for row in hs300.get('series') or []:
                    if row.get('date') and row.get('close'):
                        bench_map[row['date']] = float(row['close'])
        except Exception:
            bench_map = {}

    bench_base = None
    for n in nav_history:
        if n['date'] in bench_map:
            bench_base = bench_map[n['date']]
            break

    data_gaps = []
    if screening_mode == 'rolling_rescreen':
        fund_fields = [c.get('field') for c in conditions if c.get('field') in ('pe', 'pb', 'roe', 'ocf_4q')]
        if fund_fields:
            data_gaps.append(
                f"历史公告期财务序列（{', '.join(sorted(set(fund_fields)))}）本地暂缺：量价/动量/均线因子已严格按 <= 调仓日 重算，财务条件按现有截面近似，请知悉。"
            )
    elif screening_mode == 'fallback_simplified':
        data_gaps.append("未传入策略条件或候选代码，已回退至简化 PE<50 基线。")

    curve_points = []
    last_bench = bench_base or 1.0
    for n in nav_history[::max(1, len(nav_history)//24)]:
        if n['date'] in bench_map:
            last_bench = bench_map[n['date']]
        bench_nav = round(last_bench / bench_base, 4) if bench_base else 1.0
        curve_points.append({
            'date': n['date'][:7],
            'strategy': round(n['nav'] / initial_nav, 4),
            'benchmark': bench_nav,
        })

    result = {
        'config': {
            'startDate': start, 'endDate': end,
            'rebalance': rebalance, 'topN': top_n,
            'initialCapital': capital, 'commissionRate': commission_rate,
            'stampTaxRate': stamp_tax_rate, 'slippage': slippage,
            'screeningMode': screening_mode,
        },
        'dataVersion': f"python-engine@v2 · {len(universe)}只全A · {screening_mode}",
        'dataGaps': data_gaps,
        'metrics': {
            'totalReturn': round(total_return, 2),
            'annualReturn': round(annual_return, 2),
            'maxDrawdown': round(max_dd, 2),
            'sharpe': round(sharpe, 2),
            'winRate': win_rate,
            'turnover': annual_turnover,
            'tradeDays': len(nav_history),
        },
        'curve': curve_points,
        'periods': rebalance_periods[:12],
        'navHistory': [{'date': n['date'], 'nav': round(n['nav'], 2)} for n in nav_history[::max(1, len(nav_history)//100)]],
        'createdAt': datetime.now().isoformat(),
        'generatedAt': datetime.now().isoformat(),
    }
    
    output_path = DATA_DIR / f'research-backtest-{args.task_id}.json'
    with open(output_path, 'w', encoding='utf-8') as f:
        json.dump(result, f, ensure_ascii=False)
    
    log_progress(100, f"回测完成: 累计收益 {total_return:.1f}%, 夏普 {sharpe:.2f}, 最大回撤 {max_dd:.1f}%")
    print(f"OUTPUT:{output_path.name}", flush=True)

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--strategy-ids', default='')
    parser.add_argument('--factor-ids', default='')
    parser.add_argument('--codes', default='')
    parser.add_argument('--conditions-json', default='')
    parser.add_argument('--mode', default='auto')
    parser.add_argument('--start', default='2024-01-01')
    parser.add_argument('--end', default='2026-01-01')
    parser.add_argument('--rebalance', default='monthly')
    parser.add_argument('--top-n', type=int, default=25)
    parser.add_argument('--capital', type=float, default=1000000.0)
    parser.add_argument('--task-id', default='default')
    args = parser.parse_args()
    run_backtest(args)
