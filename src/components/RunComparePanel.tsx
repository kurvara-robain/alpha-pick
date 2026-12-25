import { useMemo, useState, useSyncExternalStore } from 'react'
import { AlertTriangle, GitCompareArrows } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { fmtPct, pctColor } from '@/lib/format'
import { getDB, subscribeDB } from '@/lib/store'
import type { BacktestResult, ExperimentRun } from '@/lib/types'

interface ComparableItem {
  id: string
  label: string
  kind: 'run' | 'backtest'
  screened: boolean
  asOfDate: string
  dateRange: string
  rebalance: string
  configHash?: string
  strategies: string[]
  factors: string[]
  picks: string[]
  metrics?: BacktestResult['metrics']
}

export default function RunComparePanel({ currentRunId }: { currentRunId?: string }) {
  const db = useSyncExternalStore(subscribeDB, getDB)

  const items = useMemo<ComparableItem[]>(() => {
    const out: ComparableItem[] = []
    const snapById = new Map((db.candidateSnapshots ?? []).map((s) => [s.id, s]))
    const btByRunId = new Map<string, BacktestResult>()
    for (const b of db.backtests ?? []) {
      const rid = (b as BacktestResult & { runId?: string }).runId
      if (rid && !btByRunId.has(rid)) btByRunId.set(rid, b)
    }

    for (const r of [...(db.runs ?? [])].reverse() as ExperimentRun[]) {
      const snap = r.candidateSnapshotId ? snapById.get(r.candidateSnapshotId) : undefined
      const bt = btByRunId.get(r.id)
      const picks =
        snap?.candidates.map((c) => `${c.stockName}(${c.stockCode})`) ??
        bt?.periods?.[0]?.picks ??
        []
      out.push({
        id: `run:${r.id}`,
        label: `Run #${r.id.slice(-6)} · ${r.originalQuery.raw || '未命名'}`,
        kind: 'run',
        screened: Boolean(snap) || r.status === 'screened' || r.status === 'completed',
        asOfDate: r.asOfDate,
        dateRange: bt ? `${bt.config.startDate} ~ ${bt.config.endDate}` : `截至 ${r.asOfDate}`,
        rebalance: bt?.config.rebalance ?? r.screeningSpec.rebalance,
        configHash: r.configHash,
        strategies: r.strategySnapshots.map((s) => s.name),
        factors: r.factorSnapshots.map((f) => f.name),
        picks,
        metrics: bt?.metrics,
      })
    }

    // 补充独立保存且未绑定 Run 的回测记录
    for (const b of db.backtests ?? []) {
      const rid = (b as BacktestResult & { runId?: string }).runId
      if (rid) continue
      out.push({
        id: `bt:${b.id}`,
        label: `回测 · ${b.config.moduleName} (${b.config.startDate.slice(2)})`,
        kind: 'backtest',
        screened: true,
        asOfDate: b.config.endDate,
        dateRange: `${b.config.startDate} ~ ${b.config.endDate}`,
        rebalance: b.config.rebalance,
        strategies: [b.config.moduleName.split('×')[0]?.trim() || '自定义策略'],
        factors: [b.config.moduleName.split('×')[1]?.trim() || '自定义因子'],
        picks: b.periods?.[0]?.picks ?? [],
        metrics: b.metrics,
      })
    }

    return out
  }, [db.runs, db.candidateSnapshots, db.backtests])

  const defaultA = currentRunId ? `run:${currentRunId}` : items[0]?.id ?? ''
  const defaultB = items.find((x) => x.id !== defaultA)?.id ?? ''

  const [idA, setIdA] = useState<string>(defaultA)
  const [idB, setIdB] = useState<string>(defaultB)

  const itemA = items.find((x) => x.id === idA) ?? items[0] ?? null
  const itemB = items.find((x) => x.id === idB) ?? items.find((x) => x.id !== itemA?.id) ?? null

  if (items.length < 2) {
    return (
      <div className="rounded-xl border border-gray-200 bg-white p-4">
        <div className="flex items-center gap-2 text-sm font-semibold text-gray-800">
          <GitCompareArrows className="size-4 text-amber-500" />
          实验版本并排对比（对照实验）
        </div>
        <p className="mt-2 text-xs text-gray-400">
          当前仅有 {items.length} 条研究/回测记录。再运行一组不同策略或因子的 Run / 回测并保存后，即可在此并排对比收益、回撤、夏普与候选股重叠度。
        </p>
      </div>
    )
  }

  const diffWarnings: string[] = []
  if (itemA && itemB) {
    if (itemA.dateRange !== itemB.dateRange) {
      diffWarnings.push(`回测区间不同（A: ${itemA.dateRange} vs B: ${itemB.dateRange}）`)
    }
    if (itemA.rebalance !== itemB.rebalance) {
      diffWarnings.push(`调仓频率不同（A: ${itemA.rebalance} vs B: ${itemB.rebalance}）`)
    }
  }

  const setA = new Set(itemA?.picks ?? [])
  const setB = new Set(itemB?.picks ?? [])
  const common = [...setA].filter((x) => setB.has(x))
  const onlyA = [...setA].filter((x) => !setB.has(x))
  const onlyB = [...setB].filter((x) => !setA.has(x))
  const unionSize = new Set([...setA, ...setB]).size
  const overlapPct = unionSize > 0 ? Math.round((common.length / unionSize) * 100) : 0

  const metricRows: {
    label: string
    a: number | undefined
    b: number | undefined
    fmt: (v: number) => string
    higherBetter: boolean
  }[] = [
    { label: '累计收益', a: itemA?.metrics?.totalReturn, b: itemB?.metrics?.totalReturn, fmt: fmtPct, higherBetter: true },
    { label: '年化收益', a: itemA?.metrics?.annualReturn, b: itemB?.metrics?.annualReturn, fmt: fmtPct, higherBetter: true },
    { label: '最大回撤', a: itemA?.metrics?.maxDrawdown, b: itemB?.metrics?.maxDrawdown, fmt: fmtPct, higherBetter: true },
    { label: '夏普比率', a: itemA?.metrics?.sharpe, b: itemB?.metrics?.sharpe, fmt: (v) => v.toFixed(2), higherBetter: true },
    { label: '胜率', a: itemA?.metrics?.winRate, b: itemB?.metrics?.winRate, fmt: (v) => `${v.toFixed(1)}%`, higherBetter: true },
    { label: '换手率', a: itemA?.metrics?.turnover, b: itemB?.metrics?.turnover, fmt: (v) => `${v.toFixed(0)}%`, higherBetter: false },
  ]

  return (
    <div className="rounded-xl border border-gray-200 bg-white p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <GitCompareArrows className="size-4 text-amber-500" />
          <h3 className="text-sm font-semibold text-gray-900">实验版本并排对比（对照实验）</h3>
        </div>
        <span className="text-[11px] text-gray-400">每次仅调整单一变量，对照检验策略增量价值</span>
      </div>

      {/* 选择 A / B */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <label className="text-[11px] font-medium text-gray-500">基准版本 A</label>
          <select
            className="w-full rounded-lg border border-gray-300 bg-gray-50 px-2.5 py-1.5 text-xs text-gray-800"
            value={itemA?.id ?? ''}
            onChange={(e) => setIdA(e.target.value)}
          >
            {items.map((x) => (
              <option key={x.id} value={x.id}>{x.label}</option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <label className="text-[11px] font-medium text-gray-500">对照版本 B</label>
          <select
            className="w-full rounded-lg border border-gray-300 bg-gray-50 px-2.5 py-1.5 text-xs text-gray-800"
            value={itemB?.id ?? ''}
            onChange={(e) => setIdB(e.target.value)}
          >
            {items.map((x) => (
              <option key={x.id} value={x.id}>{x.label}</option>
            ))}
          </select>
        </div>
      </div>

      {/* 基准/区间差异提醒 */}
      {diffWarnings.length > 0 && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
          <span>对比口径提示：{diffWarnings.join('；')}，请结合口径差异解读指标。</span>
        </div>
      )}

      {/* 绩效指标对比表 */}
      <div className="overflow-x-auto rounded-lg border border-gray-200">
        <table className="w-full text-xs">
          <thead className="bg-gray-50 text-gray-500">
            <tr className="border-b border-gray-200">
              <th className="px-3 py-2 text-left font-medium">维度 / 指标</th>
              <th className="px-3 py-2 text-right font-medium">版本 A</th>
              <th className="px-3 py-2 text-right font-medium">版本 B</th>
              <th className="px-3 py-2 text-right font-medium">差值 (B − A)</th>
            </tr>
          </thead>
          <tbody>
            <tr className="border-b border-gray-100">
              <td className="px-3 py-1.5 text-gray-500">研究区间</td>
              <td className="px-3 py-1.5 text-right font-mono text-[11px] text-gray-700">{itemA?.dateRange ?? '—'}</td>
              <td className="px-3 py-1.5 text-right font-mono text-[11px] text-gray-700">{itemB?.dateRange ?? '—'}</td>
              <td className="px-3 py-1.5 text-right text-[11px] text-gray-400">—</td>
            </tr>
            <tr className="border-b border-gray-100">
              <td className="px-3 py-1.5 text-gray-500">策略 / 因子</td>
              <td className="px-3 py-1.5 text-right text-[11px] text-gray-700">{[...(itemA?.strategies ?? []), ...(itemA?.factors ?? [])].slice(0, 3).join(' · ') || '—'}</td>
              <td className="px-3 py-1.5 text-right text-[11px] text-gray-700">{[...(itemB?.strategies ?? []), ...(itemB?.factors ?? [])].slice(0, 3).join(' · ') || '—'}</td>
              <td className="px-3 py-1.5 text-right text-[11px] text-gray-400">—</td>
            </tr>
            {metricRows.map((row) => {
              const delta = row.a !== undefined && row.b !== undefined ? row.b - row.a : null
              const improved = delta !== null ? (row.higherBetter ? delta > 0 : delta < 0) : null
              return (
                <tr key={row.label} className="border-b border-gray-50">
                  <td className="px-3 py-1.5 font-medium text-gray-700">{row.label}</td>
                  <td className="px-3 py-1.5 text-right font-mono tabular-nums text-gray-800">
                    {row.a !== undefined ? row.fmt(row.a) : '未回测'}
                  </td>
                  <td className="px-3 py-1.5 text-right font-mono tabular-nums text-gray-800">
                    {row.b !== undefined ? row.fmt(row.b) : '未回测'}
                  </td>
                  <td
                    className={`px-3 py-1.5 text-right font-mono tabular-nums font-semibold ${
                      delta === null
                        ? 'text-gray-300'
                        : improved
                          ? 'text-emerald-600'
                          : delta === 0
                            ? 'text-gray-400'
                            : pctColor(delta)
                    }`}
                  >
                    {delta === null ? '—' : `${delta > 0 ? '+' : ''}${row.fmt(delta)}`}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {/* 候选股重叠与差异（R08/T26: 任一版本未筛选时显示“待筛选”，不误报 0% 重叠） */}
      <div className="rounded-lg border border-gray-200 bg-gray-50 p-3 space-y-2 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold text-gray-800">候选股票池重叠度分析</span>
          {!itemA?.screened || !itemB?.screened ? (
            <Badge variant="outline" className="border-gray-300 bg-white font-mono text-gray-500">
              待筛选（{!itemA?.screened ? '版本 A 未筛选' : ''}{!itemA?.screened && !itemB?.screened ? ' · ' : ''}{!itemB?.screened ? '版本 B 未筛选' : ''}）
            </Badge>
          ) : (
            <Badge variant="outline" className="border-amber-300 bg-amber-50 font-mono text-amber-800">
              重合 {common.length} 只 · Jaccard 重叠率 {overlapPct}%
            </Badge>
          )}
        </div>
        <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
          <div className="rounded border border-gray-200 bg-white p-2">
            <div className="mb-1 text-[11px] font-medium text-emerald-700">共同入选 ({common.length})</div>
            <div className="flex flex-wrap gap-1">
              {common.length === 0 ? <span className="text-[11px] text-gray-400">无重叠</span> : common.slice(0, 8).map((n) => (
                <Badge key={n} variant="outline" className="border-emerald-200 bg-emerald-50 text-[10px] text-emerald-800">{n}</Badge>
              ))}
            </div>
          </div>
          <div className="rounded border border-gray-200 bg-white p-2">
            <div className="mb-1 text-[11px] font-medium text-blue-700">仅版本 A ({onlyA.length})</div>
            <div className="flex flex-wrap gap-1">
              {onlyA.length === 0 ? <span className="text-[11px] text-gray-400">无</span> : onlyA.slice(0, 8).map((n) => (
                <Badge key={n} variant="outline" className="border-blue-200 bg-blue-50 text-[10px] text-blue-800">{n}</Badge>
              ))}
            </div>
          </div>
          <div className="rounded border border-gray-200 bg-white p-2">
            <div className="mb-1 text-[11px] font-medium text-violet-700">仅版本 B ({onlyB.length})</div>
            <div className="flex flex-wrap gap-1">
              {onlyB.length === 0 ? <span className="text-[11px] text-gray-400">无</span> : onlyB.slice(0, 8).map((n) => (
                <Badge key={n} variant="outline" className="border-violet-200 bg-violet-50 text-[10px] text-violet-800">{n}</Badge>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
