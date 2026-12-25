import { useMemo, useState, useSyncExternalStore } from 'react'
import { useNavigate } from 'react-router'
import {
  AlertTriangle,
  ArrowRight,
  Briefcase,
  CheckCircle2,
  ClipboardCheck,
  Download,
  Gauge,
  Printer,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  TrendingUp,
  XCircle,
} from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { fmtNum, fmtPct, pctColor } from '@/lib/format'
import type { MarketMeta, UniverseStock } from '@/lib/marketData'
import { getDB, subscribeDB } from '@/lib/store'
import { unifiedHeldPositions } from '@/lib/portfolioLegacy'
import {
  createPaperPortfolioFromCandidate,
  createPaperPortfolioFromStocks,
  listPortfolios,
  subscribePortfolios,
} from '@/lib/portfolioStore'
import {
  clearDemoProposals,
  getTeamState,
  reviewProposal,
  seedDemoProposals,
  subscribeTeamState,
  type ProposalStatus,
  type ResearchProposal,
} from '@/lib/teamStateStore'
import { exportManagerBriefing } from '@/lib/reportExporter'

type LedgerTab = 'all' | 'live' | 'sim'

const STATUS_META: Record<ProposalStatus, { label: string; cls: string }> = {
  pending: { label: '待审批', cls: 'border-amber-300 bg-amber-50 text-amber-700' },
  approved: { label: '已标记采纳', cls: 'border-blue-300 bg-blue-50 text-blue-700' },
  adopted: { label: '已建模拟组合', cls: 'border-emerald-300 bg-emerald-50 text-emerald-700' },
  rejected: { label: '已退回补充', cls: 'border-rose-300 bg-rose-50 text-rose-700' },
}

export default function ManagerCockpit({
  indices,
  meta,
  universe,
}: {
  indices: { name: string; value: number; changePct: number }[]
  meta: MarketMeta | null
  universe: UniverseStock[]
}) {
  const navigate = useNavigate()
  const db = useSyncExternalStore(subscribeDB, getDB)
  const portfolios = useSyncExternalStore(subscribePortfolios, listPortfolios)
  const team = useSyncExternalStore(subscribeTeamState, getTeamState)
  const [ledgerTab, setLedgerTab] = useState<LedgerTab>('all')

  const priceMap = useMemo(() => {
    const m = new Map<string, UniverseStock>()
    for (const u of universe) m.set(u.code, u)
    return m
  }, [universe])

  const barePriceRecord = useMemo(() => {
    const rec: Record<string, number> = {}
    for (const u of universe) rec[u.code] = u.price
    return rec
  }, [universe])

  // ── 1. 宏观体制温度计（定性三态：恐慌 / 震荡 / 趋势）──
  const macroRegime = useMemo(() => {
    const up = meta?.upCount ?? 0
    const down = meta?.downCount ?? 0
    const total = up + down
    const upRatio = total > 0 ? (up / total) * 100 : 50
    const hs300 = indices.find((i) => i.name.includes('沪深300')) ?? indices[0]
    const hsPct = hs300?.changePct ?? 0
    const turnover = meta?.turnoverYi ?? 0

    if (upRatio < 35 || hsPct <= -1.5) {
      return {
        label: '恐慌防御态',
        tone: 'border-rose-300 bg-rose-50 text-rose-800',
        badge: 'border-rose-400 bg-rose-100 text-rose-700',
        advice: '市场情绪偏弱，优先控制总仓位与回撤，聚焦低估值防御与高股息底仓，严防左侧接飞刀。',
        upRatio,
        turnover,
      }
    }
    if (upRatio >= 62 && hsPct >= 0.8 && turnover >= 10000) {
      return {
        label: '趋势进攻态',
        tone: 'border-emerald-300 bg-emerald-50 text-emerald-900',
        badge: 'border-emerald-400 bg-emerald-100 text-emerald-700',
        advice: '广度与成交额同步放大，适合放开动量趋势与坑口突破策略，顺势持有主线龙头。',
        upRatio,
        turnover,
      }
    }
    return {
      label: '震荡分化态',
      tone: 'border-amber-300 bg-amber-50 text-amber-900',
      badge: 'border-amber-400 bg-amber-100 text-amber-700',
      advice: '结构性轮动为主，适合知行 B1/缩量共振低吸与低估值高 ROE 均衡配置，忌盲目追高。',
      upRatio,
      turnover,
    }
  }, [indices, meta])

  // ── 2. 双账本汇总（实盘账本 + 模拟组合账本）──
  const ledger = useMemo(() => {
    // 实盘来源：db.holdings + positionStore
    const unified = unifiedHeldPositions()
    const livePositions = unified.filter((u) => u.source !== 'simTrade')
    let liveCost = 0
    let liveMv = 0
    const riskAlerts: { level: 'high' | 'med'; text: string; to: string }[] = []

    for (const p of livePositions) {
      const px = priceMap.get(p.code)?.price ?? p.currentPrice ?? p.avgCost
      const mv = px * p.shares
      const cost = p.avgCost * p.shares
      liveMv += mv
      liveCost += cost
      if (cost > 0 && (mv - cost) / cost < -0.1) {
        riskAlerts.push({
          level: 'high',
          text: `实盘持仓 ${p.name} 浮亏超过 10%（${(((mv - cost) / cost) * 100).toFixed(1)}%），建议复核止损纪律`,
          to: '/holdings',
        })
      }
    }
    for (const h of db.holdings) {
      if (h.diagnosis?.advice === '卖出') {
        riskAlerts.push({
          level: 'high',
          text: `实盘持仓 ${h.name} 技术诊断触发「卖出」信号`,
          to: '/holdings',
        })
      }
    }
    if (liveMv > 0) {
      for (const p of livePositions) {
        const px = priceMap.get(p.code)?.price ?? p.currentPrice ?? p.avgCost
        const weight = (px * p.shares) / liveMv
        if (livePositions.length >= 2 && weight > 0.35) {
          riskAlerts.push({
            level: 'med',
            text: `实盘单票集中度偏高：${p.name} 占比 ${(weight * 100).toFixed(1)}%（超过 35% 红线）`,
            to: '/holdings',
          })
        }
      }
    }

    // 模拟来源：V2 PaperPortfolios + legacy simTrade
    const simLegacy = unified.filter((u) => u.source === 'simTrade')
    let simMv = 0
    let simCash = 0
    let simInitial = 0
    let simPosCount = simLegacy.length

    for (const pf of portfolios) {
      simCash += pf.cash
      simInitial += pf.initialCapital
      simPosCount += pf.positions.length
      for (const pos of pf.positions) {
        const px = priceMap.get(pos.code)?.price ?? pos.currentPrice ?? pos.avgCost
        simMv += px * pos.shares
      }
    }
    for (const p of simLegacy) {
      const px = priceMap.get(p.code)?.price ?? p.currentPrice ?? p.avgCost
      simMv += px * p.shares
      simInitial += p.avgCost * p.shares
    }

    const livePnl = liveMv - liveCost
    const simTotal = simMv + simCash
    const simPnl = simInitial > 0 ? simTotal - simInitial : 0

    return {
      live: { total: liveMv, pnl: livePnl, pnlPct: liveCost > 0 ? (livePnl / liveCost) * 100 : 0, count: livePositions.length },
      sim: { total: simTotal, pnl: simPnl, pnlPct: simInitial > 0 ? (simPnl / simInitial) * 100 : 0, count: simPosCount, portfolioCount: portfolios.length },
      all: {
        total: liveMv + simTotal,
        pnl: livePnl + simPnl,
        pnlPct: liveCost + simInitial > 0 ? ((livePnl + simPnl) / (liveCost + simInitial)) * 100 : 0,
        count: livePositions.length + simPosCount,
      },
      riskAlerts,
    }
  }, [db.holdings, portfolios, priceMap])

  const activeLedger = ledger[ledgerTab]

  // ── 3. 提案审批操作（支持「仅标记采纳」与「采纳并建模拟组合」两种选项）──
  const handleMarkApproved = (p: ResearchProposal) => {
    reviewProposal(p.id, 'approved', { reviewNote: '管理视角已标记采纳，待人工择机建仓' })
    toast.success(`已标记采纳「${p.title}」`)
  }

  const handleAdoptAndCreateSim = (p: ResearchProposal) => {
    try {
      const latest = getTeamState().proposals.find((proposal) => proposal.id === p.id)
      if (!latest || (latest.status !== 'pending' && latest.status !== 'approved')) return
      if (latest.kind === 'research' && (!latest.stockCode || latest.candidates.length !== 1 || latest.candidates[0].code !== latest.stockCode)) {
        throw new Error('个股提案缺少可确认的证券代码，无法建立模拟组合')
      }
      const hasSnapshot =
        latest.kind !== 'research' && p.candidateSnapshotId &&
        db.candidateSnapshots.some((s) => s.id === p.candidateSnapshotId)

      const portfolio = hasSnapshot
        ? createPaperPortfolioFromCandidate(
            p.runId,
            p.candidateSnapshotId!,
            p.title,
            1_000_000,
            barePriceRecord,
          )
        : createPaperPortfolioFromStocks(
            p.title,
            latest.candidates.map((c) => ({ code: c.code, name: c.name })),
            1_000_000,
            barePriceRecord,
            p.runId,
          )

      reviewProposal(p.id, 'adopted', {
        adoptedPortfolioId: portfolio.id,
        reviewNote: `已采纳并按等权建立模拟组合「${portfolio.name}」（初始资金 ¥1,000,000）`,
      })
      toast.success(`已采纳并建立模拟组合（买入 ${portfolio.positions.length} 只标的）`)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '建立模拟组合失败')
    }
  }

  const handleReject = (p: ResearchProposal) => {
    reviewProposal(p.id, 'rejected', { reviewNote: '请补充风险对冲与估值安全边际说明' })
    toast.info(`已退回提案「${p.title}」`)
  }

  const hasDemo = team.proposals.some((p) => p.isDemo)
  const pendingCount = team.proposals.filter((p) => p.status === 'pending').length

  // 计算单条提案的后验等权涨跌幅（相对提交时基准价）
  const proposalLiveReturn = (p: ResearchProposal): number | null => {
    const rets: number[] = []
    for (const c of p.candidates) {
      const live = priceMap.get(c.code)?.price
      if (live && c.benchmarkPrice > 0) {
        rets.push(((live - c.benchmarkPrice) / c.benchmarkPrice) * 100)
      }
    }
    if (rets.length === 0) return null
    return rets.reduce((a, b) => a + b, 0) / rets.length
  }

  return (
    <div className="space-y-5">
      {/* 顶部标题 + 演示数据快捷开关 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-bold text-gray-900">
            <Gauge className="h-5 w-5 text-amber-500" />
            管理者驾驶舱
          </h1>
          <p className="mt-0.5 text-xs text-gray-500">
            宏观体制温度、实盘/模拟双账本盈亏与风控红灯、团队投研提案审批一览
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              exportManagerBriefing(
                {
                  regimeLabel: macroRegime.label,
                  regimeAdvice: macroRegime.advice,
                  upRatio: macroRegime.upRatio,
                  turnoverYi: macroRegime.turnover,
                  totalEquity: ledger.all.total,
                  totalPnl: ledger.all.pnl,
                  totalPnlPct: ledger.all.pnlPct,
                  liveCount: ledger.live.count,
                  simPortfolioCount: ledger.sim.portfolioCount,
                  riskAlerts: ledger.riskAlerts.map((a) => a.text),
                  proposals: team.proposals,
                },
                'md',
              )
            }
            className="h-8 text-xs text-gray-600 hover:border-amber-300 hover:text-amber-700"
          >
            <Download className="mr-1 h-3.5 w-3.5" />
            导出简报 MD
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              exportManagerBriefing(
                {
                  regimeLabel: macroRegime.label,
                  regimeAdvice: macroRegime.advice,
                  upRatio: macroRegime.upRatio,
                  turnoverYi: macroRegime.turnover,
                  totalEquity: ledger.all.total,
                  totalPnl: ledger.all.pnl,
                  totalPnlPct: ledger.all.pnlPct,
                  liveCount: ledger.live.count,
                  simPortfolioCount: ledger.sim.portfolioCount,
                  riskAlerts: ledger.riskAlerts.map((a) => a.text),
                  proposals: team.proposals,
                },
                'pdf',
              )
            }
            className="h-8 text-xs text-gray-600 hover:border-amber-300 hover:text-amber-700"
          >
            <Printer className="mr-1 h-3.5 w-3.5" />
            打印 / PDF
          </Button>
          {!hasDemo ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                seedDemoProposals(universe)
                toast.success('已加载 2 条演示投研提案，可体验审批与一键建模拟组合')
              }}
              className="h-8 text-xs border-amber-300 text-amber-700 hover:bg-amber-50"
            >
              <Sparkles className="mr-1 h-3.5 w-3.5" />
              加载演示剧本
            </Button>
          ) : (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                clearDemoProposals()
                toast.info('已清空演示提案')
              }}
              className="h-8 text-xs text-gray-500 hover:text-rose-600"
            >
              <RotateCcw className="mr-1 h-3.5 w-3.5" />
              清空演示提案
            </Button>
          )}
        </div>
      </div>

      {/* ① 宏观体制温度计（定性三态） */}
      <Card className={`border p-4 ${macroRegime.tone}`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="outline" className={`font-semibold ${macroRegime.badge}`}>
              宏观体制 · {macroRegime.label}
            </Badge>
            <span className="text-xs font-medium">
              上涨占比 <span className="font-mono">{macroRegime.upRatio.toFixed(1)}%</span> · 两市成交{' '}
              <span className="font-mono">{fmtNum(macroRegime.turnover, 0)}</span> 亿
            </span>
          </div>
          <button
            type="button"
            onClick={() => navigate('/market')}
            className="inline-flex items-center gap-1 text-xs font-medium hover:underline"
          >
            市场全览 <ArrowRight className="h-3 w-3" />
          </button>
        </div>
        <p className="mt-2 text-xs leading-relaxed opacity-90">{macroRegime.advice}</p>
        {/* 宏观广度双色可视化条 */}
        <div className="mt-2.5">
          <div className="mb-1 flex items-center justify-between text-[10px] opacity-80">
            <span>上涨家数占比 {macroRegime.upRatio.toFixed(1)}%</span>
            <span>下跌家数占比 {(100 - macroRegime.upRatio).toFixed(1)}%</span>
          </div>
          <div className="flex h-2 overflow-hidden rounded-full bg-black/10">
            <div className="bg-rose-500/80" style={{ width: `${macroRegime.upRatio}%` }} />
            <div className="bg-emerald-500/80" style={{ width: `${100 - macroRegime.upRatio}%` }} />
          </div>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-6">
          {indices.map((idx) => (
            <div key={idx.name} className="rounded-lg border border-black/5 bg-white/85 px-2.5 py-2 text-center">
              <div className="text-[11px] text-gray-500">{idx.name.replace('指数', '')}</div>
              <div className="mt-0.5 font-mono text-sm font-bold tabular-nums text-gray-900">
                {fmtNum(idx.value)}
              </div>
              <div className={`font-mono text-[11px] tabular-nums ${pctColor(idx.changePct)}`}>
                {idx.changePct >= 0 ? '▲ ' : '▼ '}
                {fmtPct(idx.changePct)}
              </div>
            </div>
          ))}
        </div>
      </Card>

      {/* ② 双账本盈亏总览 + 风控红灯 */}
      <Card className="p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Briefcase className="h-4 w-4 text-amber-500" />
            <h2 className="text-sm font-semibold text-gray-900">双账本总览（实盘 + 模拟）</h2>
          </div>
          <div className="flex items-center gap-1 rounded-lg border border-gray-200 bg-gray-50 p-0.5 text-xs">
            {(
              [
                { key: 'all', label: '合并汇总' },
                { key: 'live', label: `实盘账本 (${ledger.live.count})` },
                { key: 'sim', label: `模拟账本 (${ledger.sim.portfolioCount}组合)` },
              ] as const
            ).map((t) => (
              <button
                key={t.key}
                type="button"
                onClick={() => setLedgerTab(t.key)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  ledgerTab === t.key ? 'bg-white text-amber-600 shadow-sm' : 'text-gray-500 hover:text-gray-800'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-lg border border-gray-200 bg-gray-50 p-3">
            <div className="text-[11px] text-gray-500">总资产 / 市值</div>
            <div className="mt-1 font-mono text-lg font-bold tabular-nums text-gray-900">
              ¥ {fmtNum(activeLedger.total, 0)}
            </div>
          </div>
          <div className="rounded-lg border border-gray-200 bg-gray-50 p-3">
            <div className="text-[11px] text-gray-500">累计浮动盈亏</div>
            <div className={`mt-1 font-mono text-lg font-bold tabular-nums ${pctColor(activeLedger.pnl)}`}>
              {activeLedger.pnl >= 0 ? '+' : ''}¥ {fmtNum(activeLedger.pnl, 0)}
            </div>
          </div>
          <div className="rounded-lg border border-gray-200 bg-gray-50 p-3">
            <div className="text-[11px] text-gray-500">累计收益率</div>
            <div className={`mt-1 font-mono text-lg font-bold tabular-nums ${pctColor(activeLedger.pnlPct)}`}>
              {fmtPct(activeLedger.pnlPct)}
            </div>
          </div>
          <div className="rounded-lg border border-gray-200 bg-gray-50 p-3">
            <div className="text-[11px] text-gray-500">持仓标的数量</div>
            <div className="mt-1 font-mono text-lg font-bold tabular-nums text-gray-900">
              {activeLedger.count} <span className="text-xs font-normal text-gray-400">只</span>
            </div>
          </div>
        </div>

        {/* 双账本资产构成比例条 */}
        {ledger.all.total > 0 && (
          <div className="mt-3 rounded-lg border border-gray-200 bg-[#F5F7FA] px-3 py-2">
            <div className="mb-1 flex items-center justify-between text-[11px] text-gray-500">
              <span>
                实盘账本 {((ledger.live.total / ledger.all.total) * 100).toFixed(1)}%（¥{fmtNum(ledger.live.total, 0)}）
              </span>
              <span>
                模拟账本 {((ledger.sim.total / ledger.all.total) * 100).toFixed(1)}%（¥{fmtNum(ledger.sim.total, 0)}）
              </span>
            </div>
            <div className="flex h-2 overflow-hidden rounded-full bg-gray-200">
              <div
                className="bg-[#175CD3]"
                style={{ width: `${(ledger.live.total / ledger.all.total) * 100}%` }}
              />
              <div
                className="bg-amber-500"
                style={{ width: `${(ledger.sim.total / ledger.all.total) * 100}%` }}
              />
            </div>
          </div>
        )}

        {/* 风控红灯区 */}
        <div className="mt-3">
          {ledger.riskAlerts.length === 0 ? (
            <div className="flex items-center justify-between rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs text-emerald-800">
              <span className="flex items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                风控红灯：当前未触发仓位超限、深度浮亏或卖出预警
              </span>
              <div className="flex items-center gap-3">
                <button type="button" onClick={() => navigate('/holdings')} className="text-emerald-700 hover:underline">
                  持仓诊股
                </button>
                <button type="button" onClick={() => navigate('/simtrade')} className="text-emerald-700 hover:underline">
                  模拟组合
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-1.5 rounded-lg border border-rose-200 bg-rose-50 p-3">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-rose-800">
                <ShieldAlert className="h-3.5 w-3.5 text-rose-600" />
                风控红灯提醒（{ledger.riskAlerts.length} 项）
              </div>
              {ledger.riskAlerts.map((a, i) => (
                <div key={i} className="flex items-center justify-between gap-2 text-xs text-rose-800">
                  <span className="flex items-center gap-1.5">
                    <AlertTriangle className="h-3 w-3 shrink-0 text-rose-500" />
                    {a.text}
                  </span>
                  <button
                    type="button"
                    onClick={() => navigate(a.to)}
                    className="shrink-0 font-medium text-rose-700 hover:underline"
                  >
                    立即核查 →
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </Card>

      {/* ③ 团队投研看板（提案审批 + 后验追踪） */}
      <Card className="p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ClipboardCheck className="h-4 w-4 text-amber-500" />
            <h2 className="text-sm font-semibold text-gray-900">团队投研提案与后验追踪</h2>
            {pendingCount > 0 && (
              <Badge variant="outline" className="border-amber-300 bg-amber-50 text-amber-700 text-[11px]">
                {pendingCount} 条待审批
              </Badge>
            )}
          </div>
          <span className="text-xs text-gray-400">
            研究员在「组合工作台 / 个股投研」提交的成果会自动汇总至此
          </span>
        </div>

        {team.proposals.length === 0 ? (
          <div className="rounded-lg border border-dashed border-gray-200 bg-gray-50/50 py-10 text-center">
            <TrendingUp className="mx-auto h-7 w-7 text-gray-300" />
            <p className="mt-2 text-sm text-gray-500">暂无研究员提交的投研提案</p>
            <p className="mt-1 text-xs text-gray-400">
              可切到「研究视角」跑一个 Run / 个股研报后一键提报，或点击右上角「加载演示剧本」体验审批流。
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {team.proposals.map((p) => {
              const st = STATUS_META[p.status]
              const liveRet = proposalLiveReturn(p)
              return (
                <div
                  key={p.id}
                  className="rounded-xl border border-gray-200 bg-white p-4 transition-colors hover:border-amber-200"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-gray-900">{p.title}</span>
                        <Badge variant="outline" className={`text-[10px] ${st.cls}`}>
                          {st.label}
                        </Badge>
                        {p.configHash && (
                          <span className="font-mono text-[10px] text-gray-400">
                            hash:{p.configHash.slice(0, 8)}
                          </span>
                        )}
                        <Badge variant="outline" className="border-gray-200 text-[10px] text-gray-500">
                          证据 {p.evidenceCount} 条
                        </Badge>
                      </div>
                      <p className="mt-1.5 text-xs leading-relaxed text-gray-600">{p.summary}</p>
                      <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px] text-gray-400">
                        <span>提交人：{p.author}</span>
                        <span>标的：{p.candidates.map((c) => c.name).slice(0, 4).join('、')}{p.candidates.length > 4 ? ` 等${p.candidates.length}只` : ''}</span>
                        {p.backtestSummary && (
                          <span className="font-mono text-gray-600">
                            回测收益 {fmtPct(p.backtestSummary.totalReturn)} · 回撤 {fmtPct(p.backtestSummary.maxDrawdown)} · 夏普 {p.backtestSummary.sharpe.toFixed(2)}
                          </span>
                        )}
                        {liveRet !== null && (
                          <span className={`font-mono font-medium ${pctColor(liveRet)}`}>
                            提报后跟踪 {fmtPct(liveRet)}
                          </span>
                        )}
                      </div>
                      {p.reviewNote && (
                        <p className="mt-1.5 text-[11px] text-gray-500">审批备注：{p.reviewNote}</p>
                      )}
                    </div>

                    {/* 审批动作区：同时提供「采纳并建模拟组合」与「仅标记采纳」 */}
                    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                      {p.status === 'pending' && (
                        <>
                          <Button
                            size="sm"
                            onClick={() => handleAdoptAndCreateSim(p)}
                            className="h-7 bg-emerald-600 px-2.5 text-xs text-white hover:bg-emerald-700"
                          >
                            <CheckCircle2 className="mr-1 h-3.5 w-3.5" />
                            采纳并建模拟组合
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => handleMarkApproved(p)}
                            className="h-7 border-blue-300 px-2.5 text-xs text-blue-700 hover:bg-blue-50"
                          >
                            仅标记采纳
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => handleReject(p)}
                            className="h-7 border-rose-200 px-2 text-xs text-rose-600 hover:bg-rose-50"
                          >
                            <XCircle className="mr-1 h-3.5 w-3.5" />
                            退回
                          </Button>
                        </>
                      )}
                      {p.status === 'approved' && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => handleAdoptAndCreateSim(p)}
                          className="h-7 border-emerald-300 px-2.5 text-xs text-emerald-700 hover:bg-emerald-50"
                        >
                          转为模拟组合
                        </Button>
                      )}
                      {p.status === 'adopted' && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => navigate('/simtrade')}
                          className="h-7 border-emerald-300 px-2.5 text-xs text-emerald-700 hover:bg-emerald-50"
                        >
                          查看模拟组合 →
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </Card>
    </div>
  )
}
