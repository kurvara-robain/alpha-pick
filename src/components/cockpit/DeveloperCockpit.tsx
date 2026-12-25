import { useMemo, useState, useSyncExternalStore } from 'react'
import { useNavigate } from 'react-router'
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Code2,
  Database,
  FlaskConical,
  Rocket,
  Wrench,
} from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import type { DataSnapshot, PitContext } from '@/lib/types'
import { loadFactorResearch, type MarketMeta } from '@/lib/marketData'
import { buildDataVersion } from '@/lib/versionMetadata'
import { useAsync } from '@/lib/useAsync'
import { getDB, subscribeDB } from '@/lib/store'
import {
  getFactorPublishStatus,
  getTeamState,
  setFactorPublishStatus,
  subscribeTeamState,
} from '@/lib/teamStateStore'

type FilterTab = 'all' | 'lab' | 'published' | 'decay'

export default function DeveloperCockpit({
  meta,
  snap,
  pit,
}: {
  meta: MarketMeta | null
  snap: DataSnapshot | null
  pit: PitContext
}) {
  const navigate = useNavigate()
  const db = useSyncExternalStore(subscribeDB, getDB)
  const team = useSyncExternalStore(subscribeTeamState, getTeamState)
  const researchState = useAsync(loadFactorResearch)
  const [tab, setTab] = useState<FilterTab>('all')

  const dataVersion = meta ? buildDataVersion(meta) : null
  const researchResults = researchState.data?.results

  const factorRows = useMemo(() => {
    const resultsMap = researchResults ?? {}
    return (db.factors ?? []).map((f) => {
      const reg = getFactorPublishStatus(f.id, f.source, team)
      const evalKey = f.id.replace('f-jq-', '').replace('f-self-', '')
      const evalData = resultsMap[evalKey] ?? resultsMap[f.id]
      const ic20 = typeof evalData?.dic20 === 'number' ? evalData.dic20 : null
      const ir = typeof evalData?.dicir20 === 'number' ? evalData.dicir20 : null
      const decayWarning = ic20 !== null && Math.abs(ic20) < 0.02
      return {
        factor: f,
        status: reg.status,
        version: reg.version,
        ic20,
        ir,
        decayWarning,
      }
    })
  }, [db.factors, researchResults, team])

  const counts = useMemo(() => {
    const lab = factorRows.filter((r) => r.status === 'lab').length
    const published = factorRows.filter((r) => r.status === 'published').length
    const decay = factorRows.filter((r) => r.decayWarning).length
    return { all: factorRows.length, lab, published, decay }
  }, [factorRows])

  const filtered = useMemo(() => {
    if (tab === 'lab') return factorRows.filter((r) => r.status === 'lab')
    if (tab === 'published') return factorRows.filter((r) => r.status === 'published')
    if (tab === 'decay') return factorRows.filter((r) => r.decayWarning)
    return factorRows
  }, [factorRows, tab])

  const dataHealthy = snap
    ? snap.syncStatus === 'synced' && snap.failureCount === 0
    : Boolean(dataVersion?.qualityGate.passed)

  const handleTogglePublish = (factorId: string, name: string, current: 'lab' | 'published') => {
    const next = current === 'lab' ? 'published' : 'lab'
    setFactorPublishStatus(factorId, next)
    toast.success(
      next === 'published'
        ? `因子「${name}」已发布上架至研究员池`
        : `因子「${name}」已退回实验室`,
    )
  }

  return (
    <div className="space-y-5">
      {/* 页头 */}
      <div>
        <h1 className="flex items-center gap-2 text-xl font-bold text-gray-900">
          <Wrench className="h-5 w-5 text-amber-500" />
          研发实验室
        </h1>
        <p className="mt-0.5 text-xs text-gray-500">
          数据与 PIT 底座监控、因子/算法「实验 → 上架」注册表、衰减排查与研究级回测入口
        </p>
      </div>

      {/* ① 数据与底座健康红灯区 */}
      <Card className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-gray-900">
            <Database className="h-4 w-4 text-amber-500" />
            数据底座与 PIT 健康状态
          </h2>
          <Badge
            variant="outline"
            className={
              dataHealthy
                ? 'border-emerald-300 bg-emerald-50 text-emerald-700'
                : 'border-rose-300 bg-rose-50 text-rose-700'
            }
          >
            {dataHealthy ? (
              <span className="inline-flex items-center gap-1">
                <CheckCircle2 className="h-3 w-3" /> 底座正常
              </span>
            ) : (
              <span className="inline-flex items-center gap-1">
                <AlertTriangle className="h-3 w-3" /> 需排查异常
              </span>
            )}
          </Badge>
        </div>

        <div className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
          {[
            { label: '全市场覆盖', value: `${(snap?.stockCount ?? dataVersion?.stockCount ?? 0).toLocaleString('zh-CN')} 只` },
            { label: '日K线深度', value: `${snap?.klineDays ?? dataVersion?.klineDays ?? '—'} 天` },
            { label: '数据源 / 同步', value: `${snap?.source ?? dataVersion?.source ?? '—'} · ${snap?.syncStatus ?? 'synced'}` },
            { label: 'PIT 基准状态', value: pit.active ? `${pit.asOfDate} (${pit.pitCapable ? '无前视' : '近似'})` : '实时快照' },
          ].map((item) => (
            <div key={item.label} className="rounded-lg border border-gray-200 bg-gray-50 p-2.5 text-center">
              <div className="text-[11px] text-gray-400">{item.label}</div>
              <div className="mt-0.5 font-mono text-xs font-semibold text-gray-800">{item.value}</div>
            </div>
          ))}
        </div>
      </Card>

      {/* ② 研发快捷工具 */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          { to: '/factors', icon: Activity, label: '因子挖掘与诊断', desc: 'Alpha158 / GA / IC衰减' },
          { to: '/strategies', icon: Code2, label: 'DSL 策略编辑器', desc: '可视化条件与 YAML 导出' },
          { to: '/pit', icon: Clock, label: 'PIT 时间旅行', desc: '历史截面回溯防前视' },
          { to: '/backtest', icon: FlaskConical, label: '研究级回测引擎', desc: 'T+1 / 涨跌停 / 滑点费用' },
        ].map((item) => (
          <button
            key={item.to}
            type="button"
            onClick={() => navigate(item.to)}
            className="flex flex-col items-start gap-1 rounded-xl border border-gray-200 bg-white p-3.5 text-left transition-colors hover:border-amber-300 hover:bg-amber-50/30"
          >
            <div className="flex w-full items-center justify-between">
              <item.icon className="h-4 w-4 text-amber-500" />
              <ArrowRight className="h-3.5 w-3.5 text-gray-300" />
            </div>
            <div className="mt-1 text-sm font-semibold text-gray-900">{item.label}</div>
            <div className="text-[11px] text-gray-400">{item.desc}</div>
          </button>
        ))}
      </div>

      {/* ③ 因子「实验 → 上架」注册表 */}
      <Card className="p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-semibold text-gray-900">
              <Rocket className="h-4 w-4 text-amber-500" />
              因子资产注册表（实验 Lab → 上架 Published）
            </h2>
            <p className="mt-0.5 text-[11px] text-gray-400">
              点击「发布上架」后，研究员的因子库将同步标记为正式可用资产；退回实验不影响历史冻结 Run。
            </p>
          </div>
          <div className="flex items-center gap-1 rounded-lg border border-gray-200 bg-gray-50 p-0.5 text-xs">
            {(
              [
                { key: 'all', label: `全部 (${counts.all})` },
                { key: 'lab', label: `实验中 (${counts.lab})` },
                { key: 'published', label: `已上架 (${counts.published})` },
                { key: 'decay', label: `衰减关注 (${counts.decay})` },
              ] as const
            ).map((t) => (
              <button
                key={t.key}
                type="button"
                onClick={() => setTab(t.key)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  tab === t.key ? 'bg-white text-amber-600 shadow-sm' : 'text-gray-500 hover:text-gray-800'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        <div className="max-h-[420px] overflow-auto rounded-lg border border-gray-200">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-gray-50">
              <tr className="border-b border-gray-200 text-left text-gray-500">
                <th className="px-3 py-2 font-medium">因子名称</th>
                <th className="px-3 py-2 font-medium">类别</th>
                <th className="px-3 py-2 font-medium">状态 / 版本</th>
                <th className="px-3 py-2 text-right font-medium">IC20</th>
                <th className="px-3 py-2 text-right font-medium">ICIR</th>
                <th className="px-3 py-2 text-right font-medium">操作</th>
              </tr>
            </thead>
            <tbody>
              {filtered.slice(0, 30).map((row) => (
                <tr key={row.factor.id} className="border-t border-gray-100 hover:bg-gray-50/70">
                  <td className="px-3 py-2">
                    <div className="flex items-center gap-1.5 font-medium text-gray-900">
                      {row.factor.name}
                      {row.decayWarning && (
                        <Badge variant="outline" className="border-rose-300 bg-rose-50 px-1 py-0 text-[10px] text-rose-600">
                          低 IC
                        </Badge>
                      )}
                    </div>
                    <div className="font-mono text-[10px] text-gray-400">{row.factor.id}</div>
                  </td>
                  <td className="px-3 py-2">
                    <Badge variant="outline" className="text-[10px] text-gray-500">
                      {row.factor.category}
                    </Badge>
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex items-center gap-1.5">
                      <Badge
                        variant="outline"
                        className={
                          row.status === 'published'
                            ? 'border-emerald-300 bg-emerald-50 text-[10px] text-emerald-700'
                            : 'border-violet-300 bg-violet-50 text-[10px] text-violet-700'
                        }
                      >
                        {row.status === 'published' ? '已上架' : '实验中 Lab'}
                      </Badge>
                      <span className="font-mono text-[10px] text-gray-400">{row.version}</span>
                    </div>
                  </td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums text-gray-700">
                    {row.ic20 !== null ? row.ic20.toFixed(4) : '—'}
                  </td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums text-gray-700">
                    {row.ir !== null ? row.ir.toFixed(2) : '—'}
                  </td>
                  <td className="px-3 py-2 text-right">
                    {row.status === 'lab' && row.ic20 === null && row.ir === null ? (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => navigate('/factors')}
                        title="上架质量闸门：须先在因子实验室完成 IC/ICIR 实测校验后方可发布至研究库"
                        className="h-6 border-amber-300 bg-amber-50/60 px-2 text-[11px] text-amber-700 hover:bg-amber-100"
                      >
                        需先验 IC →
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => handleTogglePublish(row.factor.id, row.factor.name, row.status)}
                        className={
                          row.status === 'lab'
                            ? 'h-6 border-emerald-300 px-2 text-[11px] text-emerald-700 hover:bg-emerald-50'
                            : 'h-6 border-gray-200 px-2 text-[11px] text-gray-500 hover:text-gray-800'
                        }
                      >
                        {row.status === 'lab' ? '发布上架' : '退回实验'}
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  )
}
