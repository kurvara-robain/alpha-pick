// V1.0 Investment Cockpit — minimal bootstrap
import { useEffect, useState, useSyncExternalStore } from 'react'
import { useNavigate } from 'react-router'
import {
  Activity,
  ArrowRight,
  Bell,
  BrainCircuit,
  CheckCircle2,
  ClipboardCheck,
  Database,
  FlaskConical,
  Send,
  Shield,
  Sparkles,
  TrendingUp,
} from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { ErrorBlock, LoadingBlock } from '@/components/AsyncStatus'
import { loadIndices, loadMeta, loadUniverse } from '@/lib/marketData'
import { useAsync } from '@/lib/useAsync'
import { fmtNum, fmtPct, pctColor } from '@/lib/format'
import { createDraftRun, getCandidateSnapshot } from '@/lib/experimentRun'
import { seedRunFromNL } from '@/lib/api'
import { searchRoute, todayAsOfDate } from '@/lib/nlRouting'
import { buildDataVersion } from '@/lib/versionMetadata'
import { getPitContext, getActiveSnapshot } from '@/lib/dataSnapshotStore'
import { getAlerts, checkSignalChanges, requestNotificationPermission, markAlertsRead } from '@/lib/alerts'
import { getDB, subscribeDB } from '@/lib/store'
import { getTeamState, setActiveRunId, submitProposal, subscribeTeamState } from '@/lib/teamStateStore'
import ManagerCockpit from '@/components/cockpit/ManagerCockpit'
import DeveloperCockpit from '@/components/cockpit/DeveloperCockpit'

export default function HomePage() {
  const indicesState = useAsync(loadIndices)
  const metaState = useAsync(loadMeta)
  const universeState = useAsync(loadUniverse)
  const navigate = useNavigate()
  const [query, setQuery] = useState('')
  const [alerts, setAlerts] = useState(getAlerts())
  const [showAlerts, setShowAlerts] = useState(false)
  const [showQualityDetail, setShowQualityDetail] = useState(false)
  const [qualityChecks, setQualityChecks] = useState<{ name: string; value: string; ok: boolean }[]>([])
  const teamState = useSyncExternalStore(subscribeTeamState, getTeamState)
  const db = useSyncExternalStore(subscribeDB, getDB)

  useEffect(() => {
    fetch('/data/data-quality.json')
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { checks?: { name: string; value: string; ok: boolean }[] } | null) => {
        if (d && Array.isArray(d.checks)) setQualityChecks(d.checks)
      })
      .catch(() => { /* ignore */ })
  }, [])

  useEffect(() => {
    requestNotificationPermission()
    const added = checkSignalChanges()
    if (added > 0) setAlerts(getAlerts())
  }, [])

  const loading = indicesState.loading || metaState.loading || universeState.loading
  const error = indicesState.error ?? metaState.error ?? universeState.error
  if (loading) return <LoadingBlock text="加载中…" />
  if (error) return <ErrorBlock error={error} onRetry={() => {}} />

  const indices = indicesState.data?.indices ?? []
  const universe = universeState.data ?? []
  const dataVersion = metaState.data ? buildDataVersion(metaState.data) : null
  // 规则8/10：全局 PIT 基准 + 活动数据快照（新鲜度/覆盖率/失败数/同步状态/来源/快照ID）
  const pit = getPitContext()
  const snap = getActiveSnapshot()

  // 三角色视角切换：默认研究视角；切到管理/研发视角时展示对应专属驾驶舱
  if (teamState.role === 'manager') {
    return <ManagerCockpit indices={indices} meta={metaState.data ?? null} universe={universe} />
  }
  if (teamState.role === 'developer') {
    return <DeveloperCockpit meta={metaState.data ?? null} snap={snap} pit={pit} />
  }

  const recentRuns = [...(db.runs ?? [])].slice(-4).reverse()
  const priceByCode = new Map(universe.map((u) => [u.code, u.price]))
  const submittedRunIds = new Set(teamState.proposals.map((p) => p.runId).filter(Boolean))
  const pendingProposalsCount = teamState.proposals.filter((p) => p.status === 'pending').length
  const upCount = metaState.data?.upCount ?? 0
  const downCount = metaState.data?.downCount ?? 0
  const totalBreadth = upCount + downCount
  const upRatio = totalBreadth > 0 ? (upCount / totalBreadth) * 100 : 50
  const failCount = snap?.failureCount ?? dataVersion?.failureCount ?? 0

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
      summary: `基准日 ${run.asOfDate} · 筛出 ${cSnap?.candidates.length ?? 0} 只候选标的${bt ? ` · 回测累计 ${fmtPct(bt.metrics.totalReturn)} / 回撤 ${fmtPct(bt.metrics.maxDrawdown)}` : ''}。`,
      runId: run.id,
      candidateSnapshotId: cSnap?.id,
      configHash: run.configHash,
      evidenceCount: (cSnap?.candidates.length ?? 0) > 0 ? 3 : 1,
      backtestSummary: bt
        ? { totalReturn: bt.metrics.totalReturn, maxDrawdown: bt.metrics.maxDrawdown, sharpe: bt.metrics.sharpe }
        : undefined,
      candidates: cands,
    })
    toast.success('已提交至管理视角投研看板')
  }

  const runSearch = (rawQuery: string) => {
    const q = rawQuery.trim()
    if (!q) return
    const route = searchRoute(q)
    // 持仓/板块等非筛选类查询：原路由直达，不创建 Run（legacy 行为）
    if (route === '/holdings' || route === '/market') {
      navigate(route)
      return
    }
    // V2 主链接线：NL → createDraftRun（搜索词完整落入 originalQuery）→ 携带 runId 跳转
    // 规则8：优先使用活动 PIT 基准日期（pit.active && pit.asOfDate），否则今日
    const asOfDate = pit.active && pit.asOfDate ? pit.asOfDate : todayAsOfDate()
    const run = createDraftRun({ raw: q }, asOfDate)
    setActiveRunId(run.id)
    // 规则3：NL 立即转成可执行配置（策略/因子快照），而非 0/0 空配置
    void seedRunFromNL(run.id, q, run.asOfDate)
    navigate(`${route}?runId=${run.id}`)
  }

  const handleSearch = () => runSearch(query)

  return (
    <div className="space-y-5">
      {/* ① 今日概览条（研究员首屏 KPI：市场广度 / 进行中研究 / 待审提案 / 数据状态） */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <button
          type="button"
          onClick={() => navigate('/market')}
          className="rounded-xl border border-gray-200 bg-white p-3.5 text-left transition-colors hover:border-[#175CD3]/40"
        >
          <div className="flex items-center justify-between text-[11px] text-gray-500">
            <span className="inline-flex items-center gap-1"><Activity className="h-3.5 w-3.5 text-[#175CD3]" />今日市场广度</span>
            <span className="font-mono text-[10px] text-gray-400">{fmtNum(metaState.data?.turnoverYi ?? 0, 0)}亿</span>
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="font-mono text-base font-bold tabular-nums text-rose-500">▲ {upCount.toLocaleString('zh-CN')}</span>
            <span className="text-xs text-gray-300">/</span>
            <span className="font-mono text-sm font-semibold tabular-nums text-emerald-600">▼ {downCount.toLocaleString('zh-CN')}</span>
          </div>
          <div className="mt-2 flex h-1.5 overflow-hidden rounded-full bg-gray-100">
            <div className="bg-rose-400" style={{ width: `${upRatio}%` }} />
            <div className="bg-emerald-400" style={{ width: `${100 - upRatio}%` }} />
          </div>
        </button>

        <button
          type="button"
          onClick={() => navigate('/workbench')}
          className="rounded-xl border border-gray-200 bg-white p-3.5 text-left transition-colors hover:border-[#175CD3]/40"
        >
          <div className="flex items-center justify-between text-[11px] text-gray-500">
            <span className="inline-flex items-center gap-1"><FlaskConical className="h-3.5 w-3.5 text-[#175CD3]" />研究任务</span>
            <ArrowRight className="h-3 w-3 text-gray-300" />
          </div>
          <div className="mt-1.5 font-mono text-base font-bold tabular-nums text-gray-900">
            {(db.runs ?? []).length} <span className="text-xs font-normal text-gray-400">次实验</span>
          </div>
          <div className="mt-1 text-[11px] text-gray-400">
            备选清单 {db.watchlists.length} 份 · 归档回测 {db.backtests.length} 份
          </div>
        </button>

        <button
          type="button"
          onClick={() => navigate('/research')}
          className="rounded-xl border border-gray-200 bg-white p-3.5 text-left transition-colors hover:border-[#175CD3]/40"
        >
          <div className="flex items-center justify-between text-[11px] text-gray-500">
            <span className="inline-flex items-center gap-1"><ClipboardCheck className="h-3.5 w-3.5 text-amber-500" />团队投研提案</span>
            <ArrowRight className="h-3 w-3 text-gray-300" />
          </div>
          <div className="mt-1.5 font-mono text-base font-bold tabular-nums text-gray-900">
            {teamState.proposals.length} <span className="text-xs font-normal text-gray-400">份</span>
          </div>
          <div className="mt-1 text-[11px] text-amber-700">
            {pendingProposalsCount > 0 ? `${pendingProposalsCount} 份待管理视角审批` : '全部已处理或待新提报'}
          </div>
        </button>

        <button
          type="button"
          onClick={() => navigate('/pit')}
          className="rounded-xl border border-gray-200 bg-white p-3.5 text-left transition-colors hover:border-[#175CD3]/40"
        >
          <div className="flex items-center justify-between text-[11px] text-gray-500">
            <span className="inline-flex items-center gap-1"><Database className="h-3.5 w-3.5 text-emerald-600" />数据底座</span>
            <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${failCount > 0 ? 'bg-amber-50 text-amber-700' : 'bg-emerald-50 text-emerald-700'}`}>
              {failCount > 0 ? `缺失 ${failCount} 只` : '完整'}
            </span>
          </div>
          <div className="mt-1.5 font-mono text-base font-bold tabular-nums text-gray-900">
            {(snap?.stockCount ?? dataVersion?.stockCount ?? 0).toLocaleString('zh-CN')}{' '}
            <span className="text-xs font-normal text-gray-400">只全A</span>
          </div>
          <div className="mt-1 text-[11px] text-gray-400">
            基准：{pit.active ? `PIT ${pit.asOfDate}` : '实时快照'}
          </div>
        </button>
      </div>

      {/* ② AI 自然语言选股主入口（紧凑专业化，不再堆叠重复的 6 张大图标卡） */}
      <Card className="border-gray-200 bg-white p-5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h1 className="text-lg font-bold text-gray-900">
              智能选股与投研入口 <span className="ml-1 text-xs font-normal text-gray-400">自然语言直达筛选、诊股与回测</span>
            </h1>
          </div>
          {alerts.length > 0 && (
            <button
              onClick={() => {
                setShowAlerts(!showAlerts)
                if (!showAlerts) markAlertsRead(alerts.filter((a) => !a.read).map((a) => a.id))
              }}
              className="relative rounded-full p-1.5 hover:bg-gray-100"
              aria-label="信号提醒"
            >
              <Bell className="h-4 w-4 text-gray-500" />
              {alerts.filter((a) => !a.read).length > 0 && (
                <span className="absolute -right-0.5 -top-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-rose-500 text-[10px] font-bold text-white">
                  {alerts.filter((a) => !a.read).length}
                </span>
              )}
            </button>
          )}
        </div>

        <div className="mt-3 flex items-center gap-2 rounded-xl border border-gray-300 bg-[#F5F7FA] p-1.5 focus-within:border-[#175CD3] focus-within:bg-white">
          <span className="ml-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#101828]">
            <BrainCircuit size={16} className="text-amber-400" />
          </span>
          <Input
            className="flex-1 border-0 bg-transparent py-2 text-sm shadow-none focus-visible:ring-0"
            placeholder="输入选股或研究需求，如：找低估值高ROE的股票 / 贵州茅台估值分析 / 分析持仓风险"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleSearch()}
          />
          <Button onClick={handleSearch} className="bg-[#175CD3] px-5 text-white hover:bg-[#1849A9]">
            <Sparkles className="mr-1.5 h-4 w-4" />开始研究
          </Button>
        </div>

        {/* 新手一键体验示例短句 */}
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-[11px] text-gray-400">快捷示例：</span>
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
              className="rounded-full border border-gray-200 bg-gray-50 px-2.5 py-0.5 text-[11px] text-gray-600 transition-colors hover:border-[#175CD3]/40 hover:bg-blue-50 hover:text-[#175CD3]"
            >
              {sample}
            </button>
          ))}
        </div>
      </Card>

      {/* 提醒面板 */}
      {showAlerts && alerts.length > 0 && (
        <div className="rounded-lg border border-gray-200 bg-white p-3 shadow-sm">
          {alerts.slice(0, 5).map((a) => (
            <div key={a.id} className={`flex items-start gap-2 py-1.5 text-xs ${a.read ? 'text-gray-400' : 'text-gray-900 font-medium'}`}>
              <span className={`mt-0.5 h-2 w-2 rounded-full shrink-0 ${a.severity === 'critical' ? 'bg-rose-500' : a.severity === 'warning' ? 'bg-amber-500' : 'bg-[#175CD3]'}`} />
              <div className="flex-1">{a.message}</div>
              {a.action && <a href={a.action.url} className="text-[#175CD3] hover:underline">{a.action.label}</a>}
            </div>
          ))}
        </div>
      )}

      {/* ③ 正在研究（主视觉区：研究员核心工作流） */}
      <Card className="p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-gray-900">
            <TrendingUp className="h-4 w-4 text-[#175CD3]" />
            我的研究流转（最近 Run）
          </h2>
          <span className="text-[11px] text-gray-400">完成筛选或回测后，可一键提交给「管理视角」审批</span>
        </div>
        {recentRuns.length === 0 ? (
          <div className="rounded-lg border border-dashed border-gray-200 bg-[#F5F7FA] py-8 text-center text-xs text-gray-400">
            还没有正在进行的研究任务，在上方输入一句选股需求或点一个快捷示例即可发起。
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {recentRuns.map((r) => {
              const alreadySubmitted = submittedRunIds.has(r.id)
              const canSubmit = r.status === 'screened' || r.status === 'completed'
              const snapCount = getCandidateSnapshot(r.id)?.candidates.length ?? 0
              return (
                <div key={r.id} className="flex items-center justify-between gap-2 rounded-lg border border-gray-200 bg-[#F5F7FA] px-3.5 py-2.5">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-semibold text-gray-900">
                      {r.originalQuery.raw || `Run #${r.id.slice(-6)}`}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-[10px] text-gray-500">
                      <span className="font-mono">#{r.id.slice(-6)}</span>
                      <Badge variant="outline" className="border-gray-300 bg-white px-1.5 py-0 text-[10px] text-gray-700">
                        {{
                          draft: '草稿',
                          ready: '已就绪',
                          running_screen: '筛选中',
                          screened: '已筛选',
                          running_backtest: '回测中',
                          completed: '已完成',
                          failed: '失败',
                        }[r.status] ?? r.status}
                      </Badge>
                      <span>研究基准日 {r.asOfDate}</span>
                      {snapCount > 0 && <span className="font-mono text-[#175CD3]">候选 {snapCount} 只</span>}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => navigate(`/workbench?runId=${r.id}`)}
                      className="h-7 bg-white px-2.5 text-[11px]"
                    >
                      继续
                    </Button>
                    {canSubmit && (
                      alreadySubmitted ? (
                        <Badge variant="outline" className="border-emerald-300 bg-emerald-50 text-[10px] text-emerald-700">
                          <CheckCircle2 className="mr-0.5 h-3 w-3" />已提报
                        </Badge>
                      ) : (
                        <Button
                          size="sm"
                          onClick={() => handleSubmitRunProposal(r)}
                          className="h-7 bg-[#175CD3] px-2.5 text-[11px] text-white hover:bg-[#1849A9]"
                        >
                          <Send className="mr-1 h-3 w-3" />提报
                        </Button>
                      )
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </Card>

      {/* ④ 指数快照（含涨跌方向符号 + 等宽对齐） */}
      <Card className="p-4">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-gray-900">市场快照</h3>
          <button
            type="button"
            onClick={() => navigate('/market')}
            className="inline-flex items-center gap-1 text-xs text-[#175CD3] hover:underline"
          >
            查看完整行情 <ArrowRight className="h-3 w-3" />
          </button>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-6">
          {indices.map((idx) => (
            <div key={idx.name} className="rounded-lg border border-gray-200 bg-[#F5F7FA] p-3 text-center">
              <div className="text-[11px] font-medium text-gray-500">{idx.name.replace('指数', '')}</div>
              <div className="mt-1 font-mono text-sm font-bold tabular-nums text-gray-900">{fmtNum(idx.value)}</div>
              <div className={`mt-0.5 font-mono text-xs tabular-nums ${pctColor(idx.changePct)}`}>
                {idx.changePct >= 0 ? '▲ ' : '▼ '}
                {fmtPct(idx.changePct)}
              </div>
            </div>
          ))}
        </div>
      </Card>

      {/* 数据健康（规则10：新鲜度/覆盖率/失败数/同步状态/来源/快照ID） */}
      {(snap || dataVersion) && (() => {
        const failCount = snap?.failureCount ?? dataVersion?.failureCount ?? 0
        const hasPartialFailure = failCount > 0
        const statusText = snap
          ? hasPartialFailure
            ? `已同步（${failCount} 只个股拉取缺失）`
            : '数据完整 · 已同步'
          : hasPartialFailure
            ? `核心数据可用（${failCount} 只个股拉取缺失）`
            : (dataVersion?.qualityGate.summary ?? '数据可用')
        const statusCls = hasPartialFailure
          ? 'border-amber-300 bg-amber-50 text-amber-800'
          : 'border-emerald-300 bg-emerald-50 text-emerald-700'
        return (
          <Card className="p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex items-center gap-2 text-sm font-semibold text-gray-900"><Database className="h-4 w-4 text-amber-500" />数据健康</h3>
              <div className="flex items-center gap-2">
                <Badge variant="outline" className={statusCls}>
                  {statusText}
                </Badge>
                {qualityChecks.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowQualityDetail((v) => !v)}
                    className="text-xs font-medium text-[#175CD3] hover:underline"
                  >
                    {showQualityDetail ? '收起明细' : `质检明细 (${qualityChecks.length})`}
                  </button>
                )}
              </div>
            </div>
            {showQualityDetail && qualityChecks.length > 0 && (
              <div className="mt-2.5 grid grid-cols-1 gap-1.5 rounded-lg border border-gray-200 bg-[#F5F7FA] p-2.5 text-xs sm:grid-cols-2">
                {qualityChecks.map((chk) => (
                  <div key={chk.name} className="flex items-center justify-between gap-2 rounded bg-white px-2.5 py-1.5">
                    <span className="font-medium text-gray-700">{chk.name}</span>
                    <span className={`font-mono text-[11px] ${chk.ok ? 'text-emerald-700' : 'text-rose-600'}`}>
                      {chk.ok ? '✓ ' : '✗ '}
                      {chk.value}
                    </span>
                  </div>
                ))}
              </div>
            )}
            <div className="mt-2 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
              {[
                { label: '数据批次', value: snap?.batchId ?? dataVersion?.batchId ?? '—' },
                { label: '快照状态', value: snap?.id ?? '实时快照（最新行情）' },
                { label: '全市场覆盖', value: `${(snap?.stockCount ?? dataVersion?.stockCount ?? 0).toLocaleString('zh-CN')} 只` },
                { label: 'K线深度', value: `${snap?.klineDays ?? dataVersion?.klineDays ?? '—'} 天` },
                { label: '数据源', value: snap?.source ?? dataVersion?.source ?? '—' },
                { label: '同步状态', value: (snap?.syncStatus ?? 'synced') === 'synced' ? '已同步' : (snap?.syncStatus ?? '未知') },
                { label: '缺失个股', value: `${failCount} 只` },
                { label: 'PIT 基准', value: pit.active ? (pit.asOfDate ?? '—') : '实时' },
              ].map((m) => (
                <div key={m.label} className="rounded bg-gray-50 p-2 text-center">
                  <div className="text-gray-400">{m.label}</div>
                  <div className={`mt-0.5 font-mono font-semibold ${m.label === 'PIT 基准' && pit.active && !pit.pitCapable ? 'text-amber-600' : 'text-gray-800'}`}>{m.value}</div>
                </div>
              ))}
            </div>
            {snap && (
              <div className="mt-2 text-[10px] text-gray-400">
                数据日期 {snap.dataDate} · 发布 {snap.publishDate} · PIT 能力 {pit.pitCapable ? '可用（无前视）' : pit.active ? '不足（近似）' : '未启用'}
              </div>
            )}
          </Card>
        )
      })()}

      <div className="text-[11px] text-amber-700 bg-amber-50 rounded p-3">
        <Shield className="inline h-3.5 w-3.5 mr-1" />
        行情为真实数据；评分、信号与回测为演示模型输出，不构成投资建议。
      </div>
    </div>
  )
}
