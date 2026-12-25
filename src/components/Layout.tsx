import { useState, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router'
import {
  Bot,
  BrainCircuit,
  Clock,
  CloudOff,
  FlaskConical,
  GitBranch,
  Grid2X2,
  HelpCircle,
  Search,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { Toaster } from '@/components/ui/sonner'
import GuideDrawer from '@/components/GuideDrawer'
import AIAssistantDrawer from '@/components/AIAssistantDrawer'
import CommandPalette from '@/components/CommandPalette'
import { getPitContext, setActivePit, subscribePit } from '@/lib/dataSnapshotStore'
import { forkRunForComparison, getCandidateSnapshot, getRun } from '@/lib/experimentRun'
import { subscribeDB } from '@/lib/store'
import {
  getTeamState,
  retryTeamSync,
  setActiveRole,
  setActiveRunId,
  subscribeTeamState,
  type TeamRole,
} from '@/lib/teamStateStore'

interface NavItem {
  to: string
  label: string
}

interface NavGroup {
  label: string
  items: NavItem[]
}

const ROLE_META: Record<
  TeamRole,
  {
    shortLabel: string
    fullLabel: string
    items: NavItem[]
  }
> = {
  manager: {
    shortLabel: '管理',
    fullLabel: '管理视角',
    items: [
      { to: '/', label: '驾驶舱' },
      { to: '/market', label: '市场宏观' },
      { to: '/holdings', label: '持仓诊股' },
      { to: '/simtrade', label: '模拟组合' },
      { to: '/reports', label: '研究报告' },
    ],
  },
  researcher: {
    shortLabel: '研究',
    fullLabel: '研究视角',
    items: [
      { to: '/', label: '工作台' },
      { to: '/strategies', label: '策略池' },
      { to: '/workbench', label: '组合筛选' },
      { to: '/research', label: '个股投研' },
      { to: '/backtest', label: '回测分析' },
      { to: '/my-stocks', label: '自选持仓' },
    ],
  },
  developer: {
    shortLabel: '研发',
    fullLabel: '研发视角',
    items: [
      { to: '/', label: '实验室' },
      { to: '/factors', label: '因子实验室' },
      { to: '/strategies', label: '策略与DSL' },
      { to: '/pit', label: 'PIT时间旅行' },
      { to: '/backtest', label: '回测引擎' },
    ],
  },
}

const ROLE_ORDER: TeamRole[] = ['manager', 'researcher', 'developer']

const ALL_MODULE_GROUPS: NavGroup[] = [
  {
    label: '市场',
    items: [{ to: '/market', label: '市场全览' }],
  },
  {
    label: '选股',
    items: [
      { to: '/strategies', label: '策略池' },
      { to: '/factors', label: '因子实验室' },
      { to: '/workbench', label: '组合工作台' },
      { to: '/watchlist', label: '备选清单' },
      { to: '/zettaranc', label: '知行体系' },
    ],
  },
  {
    label: '研究',
    items: [
      { to: '/research', label: '个股投研' },
      { to: '/backtest', label: '回测分析' },
      { to: '/pit', label: '时间旅行' },
      { to: '/reports', label: '研究报告' },
    ],
  },
  {
    label: '交易与我的',
    items: [
      { to: '/simtrade', label: '模拟交易' },
      { to: '/holdings', label: '持仓诊股' },
      { to: '/my-stocks', label: '自选与持仓' },
    ],
  },
]

export default function Layout() {
  const [allMenuOpen, setAllMenuOpen] = useState(false)
  const allMenuRef = useRef<HTMLDivElement>(null)
  const { pathname, search } = useLocation()
  const navigate = useNavigate()
  const [pitTick, setPitTick] = useState(0)
  const [dbTick, setDbTick] = useState(0)
  const [guideOpen, setGuideOpen] = useState(false)
  const [aiOpen, setAiOpen] = useState(false)
  const [cmdOpen, setCmdOpen] = useState(false)

  const teamState = useSyncExternalStore(subscribeTeamState, getTeamState)
  const activeRole = teamState.role
  const roleConfig = ROLE_META[activeRole]

  useEffect(() => subscribePit(() => setPitTick((t) => t + 1)), [])
  useEffect(() => subscribeDB(() => setDbTick((t) => t + 1)), [])
  void pitTick
  void dbTick
  const pit = getPitContext()

  // Cmd/Ctrl + K 全局命令搜索快捷键
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setCmdOpen((v) => !v)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  // 当前活跃研究任务（URL ?runId 优先，其次最近进入的 activeRunId）
  const urlRunId = new URLSearchParams(search).get('runId')
  const effectiveRunId = urlRunId ?? teamState.activeRunId
  const activeRun = effectiveRunId ? getRun(effectiveRunId) : null
  const activeRunSnapCount = activeRun ? (getCandidateSnapshot(activeRun.id)?.candidates.length ?? 0) : 0
  const showRunBar = Boolean(
    activeRun &&
      ['/strategies', '/factors', '/workbench', '/backtest', '/research'].some((p) =>
        pathname.startsWith(p),
      ),
  )

  const RUN_AWARE_ROUTES = new Set(['/strategies', '/factors', '/workbench', '/backtest'])
  const resolveNavTarget = (to: string) =>
    activeRun && RUN_AWARE_ROUTES.has(to) ? `${to}?runId=${activeRun.id}` : to

  const RUN_STATUS_ZH: Record<string, string> = {
    draft: '草稿',
    ready: '已就绪',
    running_screen: '筛选中',
    screened: '已筛选',
    running_backtest: '回测中',
    completed: '已完成',
    failed: '失败',
  }

  useEffect(() => {
    window.scrollTo(0, 0)
  }, [pathname])

  const pageTitle = useMemo(() => {
    if (pathname === '/') return `${roleConfig.fullLabel}｜AlphaMind OS`
    for (const g of ALL_MODULE_GROUPS) {
      for (const item of g.items) {
        if (item.to === pathname || pathname.startsWith(item.to + '/')) {
          return `${item.label}｜AlphaMind OS`
        }
      }
    }
    return 'AlphaMind OS'
  }, [pathname, roleConfig.fullLabel])
  useEffect(() => { document.title = pageTitle }, [pageTitle])

  useEffect(() => {
    if (!allMenuOpen) return
    const handleClickOutside = (e: MouseEvent) => {
      if (allMenuRef.current && !allMenuRef.current.contains(e.target as Node)) {
        setAllMenuOpen(false)
      }
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAllMenuOpen(false)
    }
    document.addEventListener('mousedown', handleClickOutside)
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handleClickOutside)
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [allMenuOpen])

  const handleSwitchRole = (nextRole: TeamRole) => {
    setActiveRole(nextRole)
    setAllMenuOpen(false)
    if (pathname !== '/') {
      navigate('/')
    }
  }

  // 环境强隔离标识：浅色低饱和胶囊（对标 Robinhood Legend Market Open）
  const envBadge = pit.active
    ? { label: `回放 · ${pit.asOfDate}`, cls: 'border-slate-300 bg-slate-100 text-slate-700', dot: 'bg-slate-500' }
    : { label: '模拟盘', cls: 'border-blue-200 bg-blue-50/90 text-[#175CD3]', dot: 'bg-[#175CD3]' }

  return (
    <div className="min-h-screen bg-[#F4F6F9] font-sans text-slate-900 antialiased">
      {/* 顶部全局工作区状态栏：纯白轻盈浅色 + 1px 发丝线（零黑底） */}
      <header className="sticky top-0 z-40 border-b border-slate-200/90 bg-white/95 backdrop-blur-sm">
        <div className="mx-auto flex h-12 max-w-[1440px] items-center gap-2.5 px-4">
          {/* 左区：Logo + 工作区切换 */}
          <Link to="/" className="flex shrink-0 items-center gap-2 transition-opacity hover:opacity-85">
            <span className="flex h-7 w-7 items-center justify-center rounded-md bg-[#175CD3]">
              <BrainCircuit size={15} className="text-white" />
            </span>
            <span className="whitespace-nowrap text-[14.5px] font-bold tracking-tight text-slate-900">
              AlphaMind<span className="ml-1 font-mono text-[12px] font-semibold text-[#175CD3]">OS</span>
            </span>
          </Link>

          <div
            className="ml-1 flex shrink-0 items-center rounded-md border border-slate-200/90 bg-slate-100/90 p-0.5"
            role="group"
            aria-label="团队角色工作区切换"
          >
            {ROLE_ORDER.map((roleKey) => {
              const meta = ROLE_META[roleKey]
              const isSelected = activeRole === roleKey
              return (
                <button
                  key={roleKey}
                  type="button"
                  onClick={() => handleSwitchRole(roleKey)}
                  title={`切换到${meta.fullLabel}工作区`}
                  className={cn(
                    'whitespace-nowrap rounded-[4px] px-2.5 py-1 text-[12.5px] font-medium transition-all',
                    isSelected
                      ? 'bg-white text-[#175CD3] shadow-xs ring-1 ring-slate-200/80'
                      : 'text-slate-600 hover:text-slate-900',
                  )}
                >
                  {meta.shortLabel}
                </button>
              )
            })}
          </div>

          <span className="h-4 w-px shrink-0 bg-slate-200" />

          {/* 角色平铺菜单 */}
          <nav className="flex h-full min-w-0 items-center overflow-x-auto">
            {roleConfig.items.map((item) => {
              const target = resolveNavTarget(item.to)
              const active = item.to === '/' ? pathname === '/' : pathname === item.to || pathname.startsWith(`${item.to}/`)
              return (
                <NavLink
                  key={`${activeRole}-${item.to}`}
                  to={target}
                  end={item.to === '/'}
                  className={cn(
                    'flex h-full shrink-0 items-center whitespace-nowrap px-2.5 text-[13.5px] font-medium transition-colors',
                    active
                      ? 'border-b-2 border-[#175CD3] text-[#175CD3]'
                      : 'text-slate-600 hover:text-slate-900',
                  )}
                >
                  {item.label}
                </NavLink>
              )
            })}
          </nav>

          {/* 全部模块快捷菜单 */}
          <div ref={allMenuRef} className="relative shrink-0">
            <button
              type="button"
              onClick={() => setAllMenuOpen((v) => !v)}
              aria-haspopup="menu"
              aria-expanded={allMenuOpen}
              className={cn(
                'inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2.5 py-1.5 text-[13px] font-medium transition-colors',
                allMenuOpen ? 'bg-slate-100 text-slate-900' : 'text-slate-500 hover:bg-slate-100 hover:text-slate-900',
              )}
            >
              <Grid2X2 className="h-3.5 w-3.5" />
              全部
            </button>

            {allMenuOpen && (
              <div
                role="menu"
                className="absolute right-0 top-full mt-1.5 grid w-[340px] grid-cols-2 gap-3 rounded-lg border border-slate-200 bg-white p-3.5 shadow-lg"
              >
                {ALL_MODULE_GROUPS.map((group) => (
                  <div key={group.label}>
                    <div className="mb-1.5 px-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
                      {group.label}
                    </div>
                    <div className="space-y-0.5">
                      {group.items.map((item) => (
                        <NavLink
                          key={item.to}
                          to={item.to}
                          role="menuitem"
                          onClick={() => setAllMenuOpen(false)}
                          className={({ isActive }) =>
                            cn(
                              'block rounded-md px-2 py-1.5 text-[13px] transition-colors',
                              isActive
                                ? 'bg-blue-50 font-semibold text-[#175CD3]'
                                : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900',
                            )
                          }
                        >
                          {item.label}
                        </NavLink>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 中右区：Cmd+K 全局命令栏 + 环境隔离胶囊 + 心跳 + AI 抽屉 */}
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setCmdOpen(true)}
              className="hidden h-8 w-36 items-center justify-between rounded-md border border-slate-200 bg-slate-50 px-2.5 text-[12.5px] text-slate-500 transition-colors hover:border-slate-300 hover:bg-white hover:text-slate-800 xl:flex"
              title="打开全局命令搜索 (Cmd/Ctrl + K)"
            >
              <span className="inline-flex items-center gap-1.5 truncate">
                <Search className="h-3.5 w-3.5 text-slate-400" />
                搜索…
              </span>
              <kbd className="rounded border border-slate-200 bg-white px-1 font-mono text-[11px] text-slate-500">
                ⌘K
              </kbd>
            </button>

            {/* 环境强隔离胶囊 */}
            <span
              className={cn(
                'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 font-mono text-[11.5px] font-semibold',
                envBadge.cls,
              )}
            >
              <span className={cn('h-1.5 w-1.5 rounded-full', envBadge.dot)} />
              {envBadge.label}
            </span>

            {/* 本地数据心跳 */}
            <span
              className="hidden shrink-0 items-center gap-1 whitespace-nowrap font-mono text-[11.5px] text-slate-500 2xl:inline-flex"
              title="本地数据源已连接"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              LOCAL
            </span>

            <button
              type="button"
              onClick={() => setAiOpen(true)}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-blue-200 bg-blue-50/80 px-2.5 text-[12.5px] font-medium text-[#175CD3] transition-colors hover:bg-blue-100/80"
              title="打开右侧 AI 研究助手（Glass-Box）"
            >
              <Bot className="h-3.5 w-3.5 text-[#175CD3]" />
              AI 助手
            </button>

            <button
              type="button"
              onClick={() => setGuideOpen(true)}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-white text-slate-500 transition-colors hover:border-slate-300 hover:bg-slate-50 hover:text-slate-800"
              title="3 分钟新手使用指南"
              aria-label="指南"
            >
              <HelpCircle className="h-4 w-4" />
            </button>
          </div>
        </div>
      </header>

      {/* 团队状态同步失败或冲突提醒 */}
      {(teamState.syncStatus === 'error' || teamState.syncStatus === 'conflict') && (
        <div className={cn('border-b', teamState.syncStatus === 'conflict' ? 'border-amber-300 bg-amber-50' : 'border-rose-200 bg-rose-50')}>
          <div className={cn('mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-2 px-4 py-1.5 text-xs', teamState.syncStatus === 'conflict' ? 'text-amber-900' : 'text-rose-800')}>
            <span className="flex items-center gap-1.5">
              <CloudOff className="h-3.5 w-3.5 shrink-0" />
              {teamState.syncStatus === 'conflict'
                ? (teamState.syncError ?? '检测到服务端版本冲突，已保留双方修改')
                : `团队状态暂未同步到服务端（仅本机草稿保存）：${teamState.syncError ?? '连接失败'}`}
            </span>
            <button type="button" onClick={() => retryTeamSync()} className="font-medium underline">
              立即重试同步
            </button>
          </div>
        </div>
      )}

      {/* 全局活跃研究任务条 */}
      {showRunBar && activeRun && (
        <div className="border-b border-amber-200 bg-amber-50/90">
          <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-2 px-4 py-1.5 text-xs text-amber-900">
            <div className="flex flex-wrap items-center gap-2">
              <FlaskConical className="h-3.5 w-3.5 shrink-0 text-amber-600" />
              <span className="font-semibold">
                当前研究：{activeRun.originalQuery.raw || `#${activeRun.id.slice(-6)}`}
              </span>
              <span className="rounded border border-amber-300 bg-white px-1.5 py-0.5 text-[11px] font-medium text-amber-800">
                {RUN_STATUS_ZH[activeRun.status] ?? activeRun.status}
              </span>
              <span className="font-mono text-xs text-amber-800/80">
                基准日 {activeRun.asOfDate}
                {activeRunSnapCount > 0 ? ` · 候选 ${activeRunSnapCount} 只` : ''}
              </span>
            </div>
            <div className="flex items-center gap-3 text-xs">
              <Link to={`/strategies?runId=${activeRun.id}`} className="font-medium text-amber-800 hover:underline">策略</Link>
              <Link to={`/workbench?runId=${activeRun.id}`} className="font-medium text-amber-800 hover:underline">筛选</Link>
              <Link to={`/backtest?runId=${activeRun.id}`} className="font-medium text-amber-800 hover:underline">回测</Link>
              <button
                type="button"
                onClick={() => {
                  const forked = forkRunForComparison(activeRun.id, { titleSuffix: '对照' })
                  setActiveRunId(forked.id)
                  toast.success(`已创建对照实验 #${forked.id.slice(-6)}，原实验保持冻结不变`)
                  navigate(`/strategies?runId=${forked.id}`)
                }}
                className="inline-flex items-center gap-0.5 font-medium text-[#175CD3] hover:underline"
              >
                <GitBranch className="h-3.5 w-3.5" />
                对照实验
              </button>
              <button
                type="button"
                onClick={() => {
                  setActiveRunId(null)
                  if (urlRunId) navigate(pathname, { replace: true })
                }}
                className="inline-flex items-center gap-0.5 text-gray-500 hover:text-rose-600"
              >
                <X className="h-3.5 w-3.5" />
                退出研究
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 全局 PIT 时间旅行状态横幅 */}
      {pit.active && (
        <div className="border-b border-cyan-200 bg-cyan-50">
          <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-2 px-4 py-1.5 text-xs text-cyan-900">
            <div className="flex items-center gap-2">
              <Clock className="h-3.5 w-3.5 shrink-0 text-cyan-600" />
              <span className="font-medium">
                PIT 时间旅行模式 · 基准日 <span className="font-mono font-semibold">{pit.asOfDate}</span>
              </span>
              <span className="rounded border border-cyan-300 bg-white px-1.5 py-0.5 text-[11px] text-cyan-700">
                {pit.pitCapable ? 'PIT 可用（无前视）' : '近似数据'}
              </span>
            </div>
            <div className="flex items-center gap-3">
              <Link to="/pit" className="text-cyan-700 hover:underline">切换日期</Link>
              <button type="button" onClick={() => setActivePit(null, null)} className="font-medium text-rose-600 hover:underline">
                退出 PIT 模式
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main content */}
      <main className="mx-auto max-w-[1440px] px-4 py-4 sm:px-6">
        <Outlet />
      </main>

      {/* Disclaimer footer */}
      <footer className="border-t border-gray-200 bg-white py-2 text-center font-mono text-xs text-gray-400">
        <span className="inline-flex items-center gap-2">
          <span className="inline-flex items-center gap-1"><span className="inline-block h-2 w-2 rounded-full bg-emerald-400" /> 行情:本地快照</span>
          <span className="text-gray-300">|</span>
          <span className="inline-flex items-center gap-1"><span className="inline-block h-2 w-2 rounded-full bg-blue-500" /> 因子/信号/回测:模型估算</span>
          <span className="text-gray-300">|</span>
          <span className="inline-flex items-center gap-1"><span className="inline-block h-2 w-2 rounded-full bg-gray-300" /> 评分/建议:演示参考</span>
        </span>
        <span className="ml-3 text-gray-300">不构成投资建议</span>
      </footer>

      <CommandPalette open={cmdOpen} onClose={() => setCmdOpen(false)} onOpenAI={() => setAiOpen(true)} />
      <GuideDrawer open={guideOpen} onClose={() => setGuideOpen(false)} />
      <AIAssistantDrawer open={aiOpen} onClose={() => setAiOpen(false)} activeRunId={activeRun?.id ?? null} />
      <Toaster richColors position="top-center" />
    </div>
  )
}
