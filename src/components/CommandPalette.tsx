import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { ArrowRight, Bot, Compass, Search, Terminal, TrendingUp } from 'lucide-react'
import { loadUniverse, type UniverseStock } from '@/lib/marketData'
import { setActiveRole, type TeamRole } from '@/lib/teamStateStore'
import { fmtNum, fmtPct, pctColor } from '@/lib/format'

const QUICK_ROUTES: { label: string; sub: string; to: string; role?: TeamRole }[] = [
  { label: '管理视角 · 驾驶舱', sub: '宏观体制、双账本、提案审批', to: '/', role: 'manager' },
  { label: '研究视角 · 工作台', sub: '智能选股、研究流转、今日概览', to: '/', role: 'researcher' },
  { label: '研发视角 · 实验室', sub: '数据底座、因子注册表、PIT', to: '/', role: 'developer' },
  { label: '市场全览', sub: '指数行情、板块热度、市场广度', to: '/market' },
  { label: '策略池与 DSL', sub: '自然语言建策略、可视化 DSL', to: '/strategies' },
  { label: '因子实验室', sub: '因子库、Alpha158 挖掘、IC 诊断', to: '/factors' },
  { label: '组合筛选工作台', sub: '策略 × 因子筛选生成候选快照', to: '/workbench' },
  { label: '回测分析与版本对比', sub: '历史回放、逐期重筛、交易仿真', to: '/backtest' },
  { label: '个股深度投研', sub: '多维雷达图、估值、证据链', to: '/research' },
  { label: 'PIT 时间旅行', sub: '历史截面回溯防前视偏差', to: '/pit' },
  { label: '模拟组合交易', sub: 'T+1 模拟撮合与组合账本', to: '/simtrade' },
  { label: '持仓诊股', sub: '持仓台账、技术与缠论诊断', to: '/holdings' },
]

export default function CommandPalette({
  open,
  onClose,
  onOpenAI,
}: {
  open: boolean
  onClose: () => void
  onOpenAI: () => void
}) {
  const navigate = useNavigate()
  const inputRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [stocks, setStocks] = useState<UniverseStock[]>([])

  useEffect(() => {
    if (!open) return
    setQuery('')
    setTimeout(() => inputRef.current?.focus(), 20)
    if (stocks.length === 0) {
      void loadUniverse().then((u) => setStocks(u)).catch(() => { /* ignore */ })
    }
  }, [open, stocks.length])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  const q = query.trim().toLowerCase()

  const matchedRoutes = useMemo(() => {
    if (!q) return QUICK_ROUTES.slice(0, 7)
    return QUICK_ROUTES.filter(
      (r) => r.label.toLowerCase().includes(q) || r.sub.toLowerCase().includes(q) || r.to.includes(q),
    ).slice(0, 6)
  }, [q])

  const matchedStocks = useMemo(() => {
    if (q.length < 2) return []
    return stocks
      .filter((s) => s.code.toLowerCase().includes(q) || s.name.toLowerCase().includes(q))
      .slice(0, 6)
  }, [q, stocks])

  if (!open) return null

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/65 pt-[12vh]" onClick={onClose}>
      <div
        className="w-full max-w-[560px] overflow-hidden rounded-[6px] border border-white/[0.12] bg-[#111215]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 搜索输入栏 */}
        <div className="flex items-center gap-2 border-b border-white/[0.06] bg-[#181A1F] px-3 py-2.5">
          <Search className="h-4 w-4 shrink-0 text-[#71717A]" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜股票代码/名称、切工作区、跳转模块，或按 Esc 关闭…"
            className="w-full border-0 bg-transparent text-[13px] text-[#F4F4F5] placeholder:text-[#71717A] focus:outline-none"
            style={{ backgroundColor: 'transparent', border: 'none' }}
          />
          <kbd className="rounded-[3px] border border-white/[0.10] bg-[#111215] px-1.5 py-0.5 font-mono text-[10px] text-[#71717A]">
            ESC
          </kbd>
        </div>

        <div className="max-h-[380px] overflow-y-auto p-2 text-[12px]">
          {/* AI 快捷触发 */}
          <button
            type="button"
            onClick={() => {
              onClose()
              onOpenAI()
            }}
            className="mb-1.5 flex w-full items-center justify-between rounded-[4px] border border-[#3B82F6]/30 bg-[#3B82F6]/10 px-3 py-2 text-left text-[#93C5FD] transition-colors hover:bg-[#3B82F6]/20"
          >
            <span className="flex items-center gap-2 font-medium">
              <Bot className="h-3.5 w-3.5 text-[#3B82F6]" />
              打开右侧 AI 研究助手（Glass-Box 条件核查与对照实验）
            </span>
            <ArrowRight className="h-3.5 w-3.5" />
          </button>

          {/* 匹配的股票 */}
          {matchedStocks.length > 0 && (
            <div className="mb-2">
              <div className="px-2 py-1 text-[10px] font-medium uppercase tracking-wider text-[#71717A]">
                个股快速投研
              </div>
              {matchedStocks.map((s) => (
                <button
                  key={s.code}
                  type="button"
                  onClick={() => {
                    onClose()
                    navigate(`/research`)
                  }}
                  className="flex w-full items-center justify-between rounded-[4px] px-2.5 py-1.5 text-left hover:bg-[#181A1F]"
                >
                  <span className="flex items-center gap-2">
                    <TrendingUp className="h-3.5 w-3.5 text-[#71717A]" />
                    <span className="font-mono text-[#A1A1AA]">{s.code}</span>
                    <span className="font-medium text-[#F4F4F5]">{s.name}</span>
                    <span className="text-[11px] text-[#71717A]">{s.industry}</span>
                  </span>
                  <span className="flex items-center gap-2 font-mono tabular-nums">
                    <span className="text-[#F4F4F5]">{fmtNum(s.price)}</span>
                    <span className={pctColor(s.changePct)}>{fmtPct(s.changePct)}</span>
                  </span>
                </button>
              ))}
            </div>
          )}

          {/* 匹配的路由与工作区 */}
          <div>
            <div className="px-2 py-1 text-[10px] font-medium uppercase tracking-wider text-[#71717A]">
              工作区与功能模块
            </div>
            {matchedRoutes.map((r) => (
              <button
                key={`${r.role ?? ''}-${r.to}-${r.label}`}
                type="button"
                onClick={() => {
                  if (r.role) setActiveRole(r.role)
                  navigate(r.to)
                  onClose()
                }}
                className="flex w-full items-center justify-between rounded-[4px] px-2.5 py-1.5 text-left hover:bg-[#181A1F]"
              >
                <span className="flex items-center gap-2">
                  {r.role ? <Terminal className="h-3.5 w-3.5 text-[#3B82F6]" /> : <Compass className="h-3.5 w-3.5 text-[#71717A]" />}
                  <span className="font-medium text-[#F4F4F5]">{r.label}</span>
                  <span className="text-[11px] text-[#71717A]">{r.sub}</span>
                </span>
                <span className="font-mono text-[10px] text-[#71717A]">{r.to}</span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}
