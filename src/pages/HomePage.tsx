// AlphaMind OS — Light-Mode Multi-Pane Quant Terminal Workspace
// Visual reference: Robinhood Legend (multi-pane + inline sparklines + soft status pills)
// × OpenBB Workspace (linked panes + Glass-Box AI) × Linear Light (crisp #FFFFFF + 1px hairlines)
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { useNavigate } from 'react-router'
import {
  Activity,
  ArrowUpRight,
  Bell,
  BookmarkPlus,
  BrainCircuit,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Database,
  FlaskConical,
  Send,
  Sparkles,
} from 'lucide-react'
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ErrorBlock, LoadingBlock } from '@/components/AsyncStatus'
import {
  DepthBarCell,
  SoftStatusPill,
  Sparkline,
  buildStockSparkline,
} from '@/components/TerminalMicroViz'
import {
  loadIndices,
  loadKline,
  loadMeta,
  loadUniverse,
  type KlineData,
  type UniverseStock,
} from '@/lib/marketData'
import { useAsync } from '@/lib/useAsync'
import { fmtNum, fmtPct, pctColor } from '@/lib/format'
import { createDraftRun, getCandidateSnapshot } from '@/lib/experimentRun'
import { seedRunFromNL } from '@/lib/api'
import { searchRoute, todayAsOfDate } from '@/lib/nlRouting'
import { buildDataVersion } from '@/lib/versionMetadata'
import { getPitContext, getActiveSnapshot } from '@/lib/dataSnapshotStore'
import {
  getAlerts,
  checkSignalChanges,
  requestNotificationPermission,
  markAlertsRead,
} from '@/lib/alerts'
import { getDB, subscribeDB, updateDB } from '@/lib/store'
import {
  getTeamState,
  setActiveRunId,
  submitProposal,
  subscribeTeamState,
} from '@/lib/teamStateStore'
import ManagerCockpit from '@/components/cockpit/ManagerCockpit'
import DeveloperCockpit from '@/components/cockpit/DeveloperCockpit'

type MoverTab = 'gainers' | 'aiTop' | 'valueRoe'
type ChartRange = 20 | 60 | 120

const RUN_STATUS_META: Record<
  string,
  { label: string; tone: 'blue' | 'emerald' | 'amber' | 'rose' | 'slate' }
> = {
  draft: { label: '草稿', tone: 'slate' },
  ready: { label: '已就绪', tone: 'blue' },
  running_screen: { label: '筛选中', tone: 'amber' },
  screened: { label: '已筛选', tone: 'blue' },
  running_backtest: { label: '回测中', tone: 'amber' },
  completed: { label: '已完成', tone: 'emerald' },
  failed: { label: '失败', tone: 'rose' },
}

export default function HomePage() {
  const indicesState = useAsync(loadIndices)
  const metaState = useAsync(loadMeta)
  const universeState = useAsync(loadUniverse)
  const navigate = useNavigate()

  const [query, setQuery] = useState('')
  const [alerts, setAlerts] = useState(getAlerts())
  const [showAlerts, setShowAlerts] = useState(false)
  const [showQualityDetail, setShowQualityDetail] = useState(false)
  const [qualityChecks, setQualityChecks] = useState<
    { name: string; value: string; ok: boolean }[]
  >([])

  // Multi-pane terminal state (Parameter Grouping)
  const [moverTab, setMoverTab] = useState<MoverTab>('aiTop')
  const [selectedCode, setSelectedCode] = useState<string>('')
  const [chartRange, setChartRange] = useState<ChartRange>(60)
  const [kline, setKline] = useState<KlineData | null>(null)
  const [klineLoading, setKlineLoading] = useState(false)

  const teamState = useSyncExternalStore(subscribeTeamState, getTeamState)
  const db = useSyncExternalStore(subscribeDB, getDB)

  useEffect(() => {
    fetch('/data/data-quality.json')
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { checks?: { name: string; value: string; ok: boolean }[] } | null) => {
        if (d && Array.isArray(d.checks)) setQualityChecks(d.checks)
      })
      .catch(() => {
        /* ignore */
      })
  }, [])

  useEffect(() => {
    requestNotificationPermission()
    const added = checkSignalChanges()
    if (added > 0) setAlerts(getAlerts())
  }, [])

  const universe = useMemo(() => universeState.data ?? [], [universeState.data])

  // Left pane: Market Movers / Focus Candidates
  const moverList = useMemo<UniverseStock[]>(() => {
    if (universe.length === 0) return []
    const valid = universe.filter((s) => s.price > 0 && !s.name.includes('ST'))
    if (moverTab === 'gainers') {
      return [...valid]
        .filter((s) => s.mktCap >= 50)
        .sort((a, b) => b.changePct - a.changePct)
        .slice(0, 10)
    }
    if (moverTab === 'valueRoe') {
      return [...valid]
        .filter((s) => (s.roe ?? 0) >= 12 && s.pe > 0 && s.pe <= 28 && s.mktCap >= 100)
        .sort((a, b) => (b.roe ?? 0) - (a.roe ?? 0))
        .slice(0, 10)
    }
    // aiTop
    return [...valid]
      .filter((s) => s.mktCap >= 80)
      .sort((a, b) => b.aiScore - a.aiScore)
      .slice(0, 10)
  }, [universe, moverTab])

  // Active linked stock across Left / Center / Right panes
  const activeStock = useMemo<UniverseStock | null>(() => {
    if (universe.length === 0) return null
    if (selectedCode) {
      const found = universe.find((s) => s.code === selectedCode)
      if (found) return found
    }
    return moverList[0] ?? universe[0] ?? null
  }, [universe, selectedCode, moverList])

  // Fetch real daily K-line whenever active linked stock changes
  useEffect(() => {
    const code = activeStock?.code
    if (!code) return
    let cancelled = false
    setKlineLoading(true)
    loadKline(code)
      .then((data) => {
        if (!cancelled) {
          setKline(data)
          setKlineLoading(false)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setKline(null)
          setKlineLoading(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [activeStock?.code])

  const chartData = useMemo(() => {
    if (!kline || !kline.dates.length) return []
    const n = kline.dates.length
    const start = Math.max(0, n - chartRange)
    const rows = []
    for (let i = start; i < n; i++) {
      rows.push({
        date: kline.dates[i].slice(5),
        fullDate: kline.dates[i],
        close: kline.closes[i],
        open: kline.opens?.[i],
        high: kline.highs?.[i],
        low: kline.lows?.[i],
        vol: kline.vols[i],
      })
    }
    return rows
  }, [kline, chartRange])

  const loading = indicesState.loading || metaState.loading || universeState.loading
  const error = indicesState.error ?? metaState.error ?? universeState.error
  if (loading) return <LoadingBlock text="加载中…" />
  if (error) return <ErrorBlock error={error} onRetry={() => {}} />

  const indices = indicesState.data?.indices ?? []
  const dataVersion = metaState.data ? buildDataVersion(metaState.data) : null
  const pit = getPitContext()
  const snap = getActiveSnapshot()

  // 三角色视角切换：默认研究视角；切到管理/研发视角时展示对应专属驾驶舱
  if (teamState.role === 'manager') {
    return <ManagerCockpit indices={indices} meta={metaState.data ?? null} universe={universe} />
  }
  if (teamState.role === 'developer') {
    return <DeveloperCockpit meta={metaState.data ?? null} snap={snap} pit={pit} />
  }

  const recentRuns = [...(db.runs ?? [])].slice(-5).reverse()
  const priceByCode = new Map(universe.map((u) => [u.code, u.price]))
  const stockByCode = new Map(universe.map((u) => [u.code, u]))
  const submittedRunIds = new Set(teamState.proposals.map((p) => p.runId).filter(Boolean))
  const upCount = metaState.data?.upCount ?? 0
  const downCount = metaState.data?.downCount ?? 0
  const totalBreadth = upCount + downCount
  const upRatio = totalBreadth > 0 ? (upCount / totalBreadth) * 100 : 50
  const failCount = snap?.failureCount ?? dataVersion?.failureCount ?? 0

  // Right-top pane: Real holdings (if any) else distinct high-ROE value watch (never duplicates left-pane top 6)
  const leftTopCodes = new Set(moverList.slice(0, 6).map((s) => s.code))
  const valueWatch = universe
    .filter((s) => s.price > 0 && !s.name.includes('ST') && !leftTopCodes.has(s.code) && (s.roe ?? 0) >= 12 && s.pe > 0 && s.pe <= 30 && s.mktCap >= 100)
    .sort((a, b) => (b.roe ?? 0) - (a.roe ?? 0))
    .slice(0, 6)

  const holdingRows =
    db.holdings.length > 0
      ? db.holdings.slice(0, 6).map((h) => {
          const live = stockByCode.get(h.code)
          const price = live?.price ?? h.cost
          const retPct = h.cost > 0 ? ((price - h.cost) / h.cost) * 100 : 0
          const mv = price * h.shares
          const totalMv = Math.max(
            1,
            db.holdings.reduce(
              (s, x) => s + (stockByCode.get(x.code)?.price ?? x.cost) * x.shares,
              0,
            ),
          )
          return {
            code: h.code,
            name: h.name,
            metricLabel: `${h.shares}股`,
            price,
            changePct: retPct,
            weightRatio: Math.min(1, mv / totalMv),
            weightText: `${fmtNum(mv / 10000, 1)}万`,
          }
        })
      : valueWatch.map((s) => ({
          code: s.code,
          name: s.name,
          metricLabel: `ROE ${fmtNum(s.roe ?? 0, 1)}%`,
          price: s.price,
          changePct: s.changePct,
          weightRatio: Math.max(0.15, Math.min(1, (s.roe ?? 0) / 35)),
          weightText: `ROE ${fmtNum(s.roe ?? 0, 1)}% · PE ${fmtNum(s.pe, 1)}`,
        }))

  const handleSubmitRunProposal = (run: (typeof recentRuns)[number]) => {
    const cSnap = getCandidateSnapshot(run.id)
    const cands = (cSnap?.candidates ?? []).slice(0, 10).map((c) => ({
      code: c.stockCode,
      name: c.stockName,
      benchmarkPrice: priceByCode.get(c.stockCode) ?? 0,
    }))
    const bt = db.backtests.find((b) => (b as { runId?: string }).runId === run.id)
    submitProposal({
      title: `Run 提案：${run.originalQuery.raw || run.id.slice(-6)}`,
      kind: 'run',
      author: '研究员（本地）',
      summary: `基准日 ${run.asOfDate} · 筛出 ${cSnap?.candidates.length ?? 0} 只候选标的${
        bt
          ? ` · 回测累计 ${fmtPct(bt.metrics.totalReturn)} / 回撤 ${fmtPct(bt.metrics.maxDrawdown)}`
          : ''
      }。`,
      runId: run.id,
      candidateSnapshotId: cSnap?.id,
      configHash: run.configHash,
      evidenceCount: (cSnap?.candidates.length ?? 0) > 0 ? 3 : 1,
      backtestSummary: bt
        ? {
            totalReturn: bt.metrics.totalReturn,
            maxDrawdown: bt.metrics.maxDrawdown,
            sharpe: bt.metrics.sharpe,
          }
        : undefined,
      candidates: cands,
    })
    toast.success('已提交至管理视角投研看板')
  }

  const runSearch = (rawQuery: string) => {
    const q = rawQuery.trim()
    if (!q) return
    const route = searchRoute(q)
    if (route === '/holdings' || route === '/market') {
      navigate(route)
      return
    }
    const asOfDate = pit.active && pit.asOfDate ? pit.asOfDate : todayAsOfDate()
    const run = createDraftRun({ raw: q }, asOfDate)
    setActiveRunId(run.id)
    void seedRunFromNL(run.id, q, run.asOfDate)
    navigate(`${route}?runId=${run.id}`)
  }

  const handleSearch = () => runSearch(query)

  const handleAddWatch = (stock: UniverseStock) => {
    const targetWl = db.watchlists[0]
    if (!targetWl) {
      toast.info('暂无自选清单，请前往自选持仓页创建')
      return
    }
    if (targetWl.items.some((item) => item.code === stock.code)) {
      toast.info(`${stock.name} 已在「${targetWl.name}」中`)
      return
    }
    updateDB((draft) => {
      const wl = draft.watchlists.find((w) => w.id === targetWl.id)
      if (wl && !wl.items.some((i) => i.code === stock.code)) {
        wl.items.unshift({
          code: stock.code,
          name: stock.name,
          reasons: [`AI综合分 ${stock.aiScore}`],
        })
      }
    })
    toast.success(`已将 ${stock.name} (${stock.code}) 加入「${targetWl.name}」`)
  }

  const chartIsUp =
    chartData.length >= 2
      ? chartData[chartData.length - 1].close >= chartData[0].close
      : (activeStock?.changePct ?? 0) >= 0
  const chartStroke = chartIsUp ? '#E11D48' : '#059669'
  const lastBar = chartData[chartData.length - 1]
  const unreadAlerts = alerts.filter((a) => !a.read).length

  return (
    <div className="space-y-3">
      {/* ① 顶部单行极简 Verdict + 指数 Ticker 条（1px 发丝线分隔，零厚重卡片堆砌） */}
      <section className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200/90 bg-white px-3.5 py-2">
        {/* 市场广度 */}
        <button
          type="button"
          onClick={() => navigate('/market')}
          className="flex items-center gap-3 text-left transition-opacity hover:opacity-80"
        >
          <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-500">
            <Activity className="h-3.5 w-3.5 text-[#175CD3]" />
            广度
          </span>
          <span className="font-mono text-[13px] font-semibold tabular-nums text-rose-600">
            ▲{upCount.toLocaleString('zh-CN')}
          </span>
          <span className="font-mono text-[13px] font-semibold tabular-nums text-emerald-600">
            ▼{downCount.toLocaleString('zh-CN')}
          </span>
          <div className="hidden h-1.5 w-16 overflow-hidden rounded-full bg-slate-100 sm:flex">
            <div className="bg-rose-400" style={{ width: `${upRatio}%` }} />
            <div className="bg-emerald-400" style={{ width: `${100 - upRatio}%` }} />
          </div>
          <span className="hidden font-mono text-xs tabular-nums text-slate-400 md:inline">
            {fmtNum(metaState.data?.turnoverYi ?? 0, 0)}亿
          </span>
        </button>

        <span className="hidden h-4 w-px bg-slate-200 lg:inline-block" />

        {/* 核心指数单行 Ticker */}
        <div className="flex flex-1 items-center gap-4 overflow-x-auto py-0.5">
          {indices.slice(0, 4).map((idx) => (
            <button
              key={idx.name}
              type="button"
              onClick={() => navigate('/market')}
              className="flex shrink-0 items-baseline gap-1.5 hover:opacity-80"
            >
              <span className="text-xs text-slate-500">{idx.name.replace('指数', '')}</span>
              <span className="font-mono text-[13px] font-semibold tabular-nums text-slate-900">
                {fmtNum(idx.value)}
              </span>
              <span className={`font-mono text-xs tabular-nums ${pctColor(idx.changePct)}`}>
                {idx.changePct >= 0 ? '▲' : '▼'}
                {fmtPct(idx.changePct)}
              </span>
            </button>
          ))}
        </div>

        {/* 右侧：数据状态胶囊 + 提醒 */}
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => setShowQualityDetail((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-xs text-slate-600 transition-colors hover:border-slate-300 hover:bg-white"
            title="展开/收起数据底座健康状态"
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${failCount > 0 ? 'bg-amber-500' : 'bg-emerald-500'}`}
            />
            <span className="font-mono tabular-nums">
              全A {(snap?.stockCount ?? dataVersion?.stockCount ?? 0).toLocaleString('zh-CN')}
            </span>
            {showQualityDetail ? (
              <ChevronUp className="h-3 w-3 text-slate-400" />
            ) : (
              <ChevronDown className="h-3 w-3 text-slate-400" />
            )}
          </button>

          {alerts.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setShowAlerts(!showAlerts)
                if (!showAlerts) markAlertsRead(alerts.filter((a) => !a.read).map((a) => a.id))
              }}
              className="relative rounded-md border border-slate-200 bg-white p-1.5 text-slate-500 hover:bg-slate-50 hover:text-slate-800"
              aria-label="信号提醒"
            >
              <Bell className="h-3.5 w-3.5" />
              {unreadAlerts > 0 && (
                <span className="absolute -right-1 -top-1 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-rose-500 text-[10px] font-bold text-white">
                  {unreadAlerts}
                </span>
              )}
            </button>
          )}
        </div>
      </section>

      {/* 折叠式提醒面板 */}
      {showAlerts && alerts.length > 0 && (
        <div className="rounded-md border border-slate-200 bg-white p-3">
          {alerts.slice(0, 5).map((a) => (
            <div
              key={a.id}
              className={`flex items-start gap-2 py-1 text-xs ${
                a.read ? 'text-slate-400' : 'font-medium text-slate-900'
              }`}
            >
              <span
                className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${
                  a.severity === 'critical'
                    ? 'bg-rose-500'
                    : a.severity === 'warning'
                      ? 'bg-amber-500'
                      : 'bg-[#175CD3]'
                }`}
              />
              <div className="flex-1">{a.message}</div>
              {a.action && (
                <a href={a.action.url} className="text-[#175CD3] hover:underline">
                  {a.action.label}
                </a>
              )}
            </div>
          ))}
        </div>
      )}

      {/* ② 极简紧凑自然语言指令条（紧贴顶部，不浪费首屏空间） */}
      <section className="rounded-md border border-slate-200/90 bg-white px-3.5 py-2.5">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="flex flex-1 items-center gap-2 rounded-md border border-slate-200 bg-slate-50/70 px-2.5 py-1 focus-within:border-[#175CD3] focus-within:bg-white">
            <BrainCircuit className="h-4 w-4 shrink-0 text-[#175CD3]" />
            <Input
              className="h-8 flex-1 border-0 bg-transparent px-1 text-[13.5px] shadow-none focus-visible:ring-0"
              placeholder="输入自然语言选股或投研指令，例如：找低估值高ROE的股票 / 贵州茅台估值分析 / 分析持仓风险"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleSearch()}
            />
            <Button
              size="sm"
              onClick={handleSearch}
              className="h-7 shrink-0 rounded bg-[#175CD3] px-3.5 text-xs font-medium text-white hover:bg-[#1849A9]"
            >
              <Sparkles className="mr-1 h-3.5 w-3.5" />
              开始研究
            </Button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {[
              '找低估值高ROE的股票',
              '近20个交易日涨幅排名前30%且剔除ST',
              '贵州茅台估值分析',
              '分析持仓风险',
            ].map((sample) => (
              <button
                key={sample}
                type="button"
                onClick={() => {
                  setQuery(sample)
                  runSearch(sample)
                }}
                className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-600 transition-colors hover:border-blue-200 hover:bg-blue-50 hover:text-[#175CD3]"
              >
                {sample}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* ③ 三栏联动多窗格终端主画布（1px 发丝线分区，点击左侧/右侧任意标的联动中间走势图） */}
      <section className="grid grid-cols-1 gap-2.5 lg:grid-cols-12">
        {/* 左窗格：市场异动 & 焦点标的（内嵌 Sparkline 迷你走势 + 等宽右对齐数字） */}
        <div className="flex flex-col overflow-hidden rounded-md border border-slate-200/90 bg-white lg:col-span-4">
          <div className="flex items-center justify-between border-b border-slate-200/80 px-3 py-2">
            <span className="text-[13px] font-semibold text-slate-900">焦点标的</span>
            <div className="flex items-center gap-0.5 rounded bg-slate-100 p-0.5 text-xs">
              {(
                [
                  { id: 'aiTop', label: '高分精选' },
                  { id: 'gainers', label: '涨幅榜' },
                  { id: 'valueRoe', label: '低估高ROE' },
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setMoverTab(t.id)}
                  className={`rounded px-2 py-0.5 text-xs font-medium transition-colors ${
                    moverTab === t.id
                      ? 'bg-white text-[#175CD3] shadow-xs'
                      : 'text-slate-500 hover:text-slate-800'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 overflow-x-auto">
            <table className="w-full border-collapse text-[12.5px]">
              <thead>
                <tr className="border-b border-slate-100 bg-slate-50/70 text-[11.5px] font-medium text-slate-500">
                  <th className="px-3 py-1.5 text-left">标的</th>
                  <th className="px-1.5 py-1.5 text-center">趋势</th>
                  <th className="px-2 py-1.5 text-right">现价</th>
                  <th className="px-3 py-1.5 text-right">涨跌幅</th>
                </tr>
              </thead>
              <tbody>
                {moverList.map((s) => {
                  const isSelected = activeStock?.code === s.code
                  return (
                    <tr
                      key={s.code}
                      onClick={() => setSelectedCode(s.code)}
                      className={`cursor-pointer border-b border-slate-100/80 transition-colors ${
                        isSelected
                          ? 'bg-blue-50/75'
                          : 'hover:bg-slate-50'
                      }`}
                    >
                      <td className="px-3 py-1.5">
                        <div className="flex items-center gap-1.5">
                          {isSelected && (
                            <span className="h-3.5 w-0.5 rounded-full bg-[#175CD3]" />
                          )}
                          <div>
                            <div className="font-medium leading-tight text-slate-900">
                              {s.name}
                            </div>
                            <div className="font-mono text-[11px] text-slate-400">
                              {s.code.split('.')[0]} · {s.industry}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="px-1.5 py-1.5 text-center">
                        <Sparkline
                          values={buildStockSparkline(s)}
                          positive={s.changePct >= 0}
                          width={54}
                          height={18}
                        />
                      </td>
                      <td className="px-2 py-1.5 text-right font-mono font-medium tabular-nums text-slate-900">
                        {fmtNum(s.price)}
                      </td>
                      <td
                        className={`px-3 py-1.5 text-right font-mono font-semibold tabular-nums ${pctColor(
                          s.changePct,
                        )}`}
                      >
                        {fmtPct(s.changePct)}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* 中窗格：全局联动标的走势图 + 单行 OHLCV & 估值条 + 底部因子深度条 */}
        <div className="flex flex-col overflow-hidden rounded-md border border-slate-200/90 bg-white lg:col-span-5">
          {activeStock ? (
            <>
              {/* 单行极简标的信息 & 操作条 */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 px-3.5 py-2">
                <div className="flex items-baseline gap-2">
                  <span className="text-[15px] font-bold text-slate-900">
                    {activeStock.name}
                  </span>
                  <span className="font-mono text-xs text-slate-400">{activeStock.code}</span>
                  <span className="font-mono text-[15px] font-bold tabular-nums text-slate-900">
                    {fmtNum(activeStock.price)}
                  </span>
                  <span
                    className={`font-mono text-xs font-semibold tabular-nums ${pctColor(
                      activeStock.changePct,
                    )}`}
                  >
                    {activeStock.changePct >= 0 ? '▲' : '▼'}
                    {fmtPct(activeStock.changePct)}
                  </span>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleAddWatch(activeStock)}
                    className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-600 transition-colors hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900"
                  >
                    <BookmarkPlus className="h-3.5 w-3.5" />
                    自选
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate(`/research?code=${activeStock.code}`)}
                    className="inline-flex items-center gap-1 rounded bg-[#175CD3] px-2.5 py-1 text-xs font-medium text-white transition-colors hover:bg-[#1849A9]"
                  >
                    深度投研
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {/* 单行 OHLCV & 核心基本面指标条（对标 Robinhood Legend 图表顶栏） */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/50 px-3.5 py-1.5 text-xs">
                <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums text-slate-600">
                  {lastBar?.open != null && (
                    <span>
                      <span className="text-slate-400">开</span> {fmtNum(lastBar.open)}
                    </span>
                  )}
                  {lastBar?.high != null && (
                    <span>
                      <span className="text-slate-400">高</span> {fmtNum(lastBar.high)}
                    </span>
                  )}
                  {lastBar?.low != null && (
                    <span>
                      <span className="text-slate-400">低</span> {fmtNum(lastBar.low)}
                    </span>
                  )}
                  <span>
                    <span className="text-slate-400">PE</span> {fmtNum(activeStock.pe, 1)}
                  </span>
                  <span>
                    <span className="text-slate-400">ROE</span>{' '}
                    {activeStock.roe != null ? `${fmtNum(activeStock.roe, 1)}%` : '—'}
                  </span>
                  <span>
                    <span className="text-slate-400">市值</span> {fmtNum(activeStock.mktCap, 0)}亿
                  </span>
                </div>

                {/* 周期切换 */}
                <div className="flex items-center gap-0.5 rounded bg-slate-100 p-0.5">
                  {([20, 60, 120] as const).map((r) => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => setChartRange(r)}
                      className={`rounded px-2 py-0.5 font-mono text-[11.5px] font-medium transition-colors ${
                        chartRange === r
                          ? 'bg-white text-[#175CD3] shadow-xs'
                          : 'text-slate-500 hover:text-slate-800'
                      }`}
                    >
                      {r}日
                    </button>
                  ))}
                </div>
              </div>

              {/* 干净无杂乱网格线走势图 */}
              <div className="relative h-[260px] w-full px-2 pt-3">
                {klineLoading ? (
                  <div className="flex h-full items-center justify-center text-xs text-slate-400">
                    加载 {activeStock.name} 历史走势…
                  </div>
                ) : chartData.length > 0 ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={chartData} margin={{ top: 6, right: 12, left: 0, bottom: 2 }}>
                      <defs>
                        <linearGradient id="focusAreaGrad" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor={chartStroke} stopOpacity={0.16} />
                          <stop offset="100%" stopColor={chartStroke} stopOpacity={0.0} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid
                        vertical={false}
                        stroke="rgba(15, 23, 42, 0.05)"
                        strokeDasharray="3 3"
                      />
                      <XAxis
                        dataKey="date"
                        tick={{ fontSize: 11, fill: '#94A3B8' }}
                        axisLine={false}
                        tickLine={false}
                        minTickGap={28}
                      />
                      <YAxis
                        domain={['auto', 'auto']}
                        orientation="right"
                        tick={{ fontSize: 11, fill: '#94A3B8' }}
                        axisLine={false}
                        tickLine={false}
                        width={46}
                        tickFormatter={(v: number) => v.toFixed(1)}
                      />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: '#FFFFFF',
                          borderColor: '#E2E8F0',
                          borderRadius: 6,
                          fontSize: 12,
                          boxShadow: '0 4px 12px rgba(15,23,42,0.06)',
                        }}
                        formatter={(value: unknown) => [
                          `${fmtNum(Number(value))} 元`,
                          '收盘价',
                        ]}
                        labelFormatter={(label) => `日期 ${String(label)}`}
                      />
                      <Area
                        type="monotone"
                        dataKey="close"
                        stroke={chartStroke}
                        strokeWidth={1.75}
                        fill="url(#focusAreaGrad)"
                        dot={false}
                        activeDot={{ r: 3.5, strokeWidth: 0, fill: chartStroke }}
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                ) : (
                  <div className="flex h-full items-center justify-center text-xs text-slate-400">
                    暂无该标的日线数据
                  </div>
                )}
              </div>

              {/* 底部因子速览（DepthBar 微可视化） */}
              <div className="mt-auto grid grid-cols-2 gap-1.5 border-t border-slate-100 bg-slate-50/40 p-2.5 sm:grid-cols-4">
                <DepthBarCell ratio={activeStock.aiScore / 100} tone="blue">
                  <div className="text-[11px] text-slate-500">AI 综合分</div>
                  <div className="font-mono text-[13px] font-bold tabular-nums text-slate-900">
                    {activeStock.aiScore}
                  </div>
                </DepthBarCell>
                <DepthBarCell
                  ratio={Math.min(1, Math.abs(activeStock.mom20) / 30)}
                  tone={activeStock.mom20 >= 0 ? 'rose' : 'emerald'}
                >
                  <div className="text-[11px] text-slate-500">20日动量</div>
                  <div
                    className={`font-mono text-[13px] font-bold tabular-nums ${pctColor(
                      activeStock.mom20,
                    )}`}
                  >
                    {fmtPct(activeStock.mom20)}
                  </div>
                </DepthBarCell>
                <DepthBarCell ratio={activeStock.pos60 / 100} tone="amber">
                  <div className="text-[11px] text-slate-500">60日位置</div>
                  <div className="font-mono text-[13px] font-bold tabular-nums text-slate-900">
                    {fmtNum(activeStock.pos60, 0)}%
                  </div>
                </DepthBarCell>
                <DepthBarCell ratio={Math.min(1, Math.max(0, (activeStock.roe ?? 0) / 30))} tone="emerald">
                  <div className="text-[11px] text-slate-500">加权 ROE</div>
                  <div className="font-mono text-[13px] font-bold tabular-nums text-slate-900">
                    {activeStock.roe != null ? `${fmtNum(activeStock.roe, 1)}%` : '—'}
                  </div>
                </DepthBarCell>
              </div>
            </>
          ) : (
            <div className="flex h-64 items-center justify-center text-xs text-slate-400">
              请在左侧选择标的查看联动走势
            </div>
          )}
        </div>

        {/* 右窗格：上-持仓/精选仓位深度条 + 下-最近研究 Run 状态流 */}
        <div className="flex flex-col gap-2.5 lg:col-span-3">
          {/* 右上：持仓 / 精选标的（Depth Bar 占比条） */}
          <div className="overflow-hidden rounded-md border border-slate-200/90 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200/80 px-3 py-2">
              <span className="text-[13px] font-semibold text-slate-900">
                {db.holdings.length > 0 ? '我的持仓' : '高 ROE 价值追踪'}
              </span>
              <button
                type="button"
                onClick={() => navigate(db.holdings.length > 0 ? '/holdings' : '/workbench')}
                className="text-xs font-medium text-[#175CD3] hover:underline"
              >
                全部
              </button>
            </div>
            <div className="divide-y divide-slate-100/80 p-1.5">
              {holdingRows.map((row) => {
                const isSelected = activeStock?.code === row.code
                return (
                  <button
                    key={row.code}
                    type="button"
                    onClick={() => setSelectedCode(row.code)}
                    className={`block w-full rounded text-left transition-colors ${
                      isSelected ? 'ring-1 ring-[#175CD3]/40' : ''
                    }`}
                  >
                    <DepthBarCell
                      ratio={row.weightRatio}
                      tone={row.changePct >= 0 ? 'rose' : 'emerald'}
                      className="py-1.5"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <div className="min-w-0">
                          <div className="truncate font-medium text-slate-900">{row.name}</div>
                          <div className="font-mono text-[11px] text-slate-400">
                            {row.weightText}
                          </div>
                        </div>
                        <div className="shrink-0 text-right font-mono tabular-nums">
                          <div className="font-medium text-slate-900">{fmtNum(row.price)}</div>
                          <div className={`text-[11.5px] font-semibold ${pctColor(row.changePct)}`}>
                            {fmtPct(row.changePct)}
                          </div>
                        </div>
                      </div>
                    </DepthBarCell>
                  </button>
                )
              })}
            </div>
          </div>

          {/* 右下：最近研究 Run（低饱和半透明状态胶囊 + 一键继续/提报） */}
          <div className="flex flex-1 flex-col overflow-hidden rounded-md border border-slate-200/90 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200/80 px-3 py-2">
              <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-slate-900">
                <FlaskConical className="h-3.5 w-3.5 text-[#175CD3]" />
                最近研究 Run
              </span>
              <span className="font-mono text-[11px] text-slate-400">
                {(db.runs ?? []).length} 条
              </span>
            </div>

            {recentRuns.length === 0 ? (
              <div className="flex flex-1 items-center justify-center p-4 text-center text-xs text-slate-400">
                在上方输入选股需求或点击示例，即可发起首个研究任务。
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {recentRuns.map((r) => {
                  const alreadySubmitted = submittedRunIds.has(r.id)
                  const canSubmit = r.status === 'screened' || r.status === 'completed'
                  const snapCount = getCandidateSnapshot(r.id)?.candidates.length ?? 0
                  const statusMeta = RUN_STATUS_META[r.status] ?? {
                    label: r.status,
                    tone: 'slate' as const,
                  }
                  return (
                    <div key={r.id} className="px-3 py-2 hover:bg-slate-50/70">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-xs font-medium text-slate-900">
                          {r.originalQuery.raw || `Run #${r.id.slice(-6)}`}
                        </span>
                        <SoftStatusPill label={statusMeta.label} tone={statusMeta.tone} />
                      </div>
                      <div className="mt-1.5 flex items-center justify-between gap-2">
                        <span className="font-mono text-[11px] text-slate-400">
                          {r.asOfDate}
                          {snapCount > 0 ? ` · ${snapCount}只` : ''}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => navigate(`/workbench?runId=${r.id}`)}
                            className="rounded border border-slate-200 bg-white px-2 py-0.5 text-[11.5px] font-medium text-slate-700 hover:border-slate-300 hover:bg-slate-50"
                          >
                            继续
                          </button>
                          {canSubmit &&
                            (alreadySubmitted ? (
                              <span className="inline-flex items-center gap-0.5 text-[11px] font-medium text-emerald-600">
                                <CheckCircle2 className="h-3 w-3" />
                                已提报
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => handleSubmitRunProposal(r)}
                                className="inline-flex items-center gap-0.5 rounded bg-[#175CD3] px-2 py-0.5 text-[11.5px] font-medium text-white hover:bg-[#1849A9]"
                              >
                                <Send className="h-2.5 w-2.5" />
                                提报
                              </button>
                            ))}
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* ④ 折叠式数据底座质检明细（点击顶部「全A」胶囊展开，不占首屏） */}
      {showQualityDetail && (snap || dataVersion) && (
        <section className="rounded-md border border-slate-200/90 bg-white p-3.5">
          <div className="mb-2.5 flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-slate-900">
              <Database className="h-3.5 w-3.5 text-[#175CD3]" />
              数据底座与质检明细
            </span>
            <SoftStatusPill
              label={failCount > 0 ? `缺失 ${failCount} 只` : '数据完整 · 已同步'}
              tone={failCount > 0 ? 'amber' : 'emerald'}
            />
          </div>

          <div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4 lg:grid-cols-8">
            {[
              { label: '数据批次', value: snap?.batchId ?? dataVersion?.batchId ?? '—' },
              { label: '全市场覆盖', value: `${(snap?.stockCount ?? dataVersion?.stockCount ?? 0).toLocaleString('zh-CN')} 只` },
              { label: 'K线深度', value: `${snap?.klineDays ?? dataVersion?.klineDays ?? '—'} 天` },
              { label: '数据源', value: snap?.source ?? dataVersion?.source ?? '—' },
              { label: '同步状态', value: (snap?.syncStatus ?? 'synced') === 'synced' ? '已同步' : (snap?.syncStatus ?? '未知') },
              { label: '缺失个股', value: `${failCount} 只` },
              { label: 'PIT 基准', value: pit.active ? (pit.asOfDate ?? '—') : '实时' },
              { label: '快照状态', value: snap?.id ?? '实时快照' },
            ].map((m) => (
              <div key={m.label} className="rounded border border-slate-100 bg-slate-50/70 px-2.5 py-2">
                <div className="text-[11px] text-slate-400">{m.label}</div>
                <div className="mt-0.5 truncate font-mono font-semibold text-slate-800">
                  {m.value}
                </div>
              </div>
            ))}
          </div>

          {qualityChecks.length > 0 && (
            <div className="mt-2.5 grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
              {qualityChecks.map((chk) => (
                <div
                  key={chk.name}
                  className="flex items-center justify-between gap-2 rounded border border-slate-100 bg-slate-50/50 px-2.5 py-1.5 text-xs"
                >
                  <span className="font-medium text-slate-700">{chk.name}</span>
                  <span
                    className={`font-mono text-[11.5px] ${
                      chk.ok ? 'text-emerald-700' : 'text-rose-600'
                    }`}
                  >
                    {chk.ok ? '✓ ' : '✗ '}
                    {chk.value}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  )
}
