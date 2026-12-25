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

  // 环境强隔离标识：PIT 回放（灰）/ 模拟盘（冰蓝）
  const envBadge = pit.active
    ? { label: `回放 · ${pit.asOfDate}`, cls: 'border-white/15 bg-[#1F2229] text-[#A1A1AA]' }
    : { label: '模拟盘', cls: 'border-[#3B82F6]/35 bg-[#3B82F6]/15 text-[#60A5FA]' }

  return (
    <div className="terminal-dark min-h-screen bg-[#09090B] font-sans text-[#F4F4F5] antialiased">
      {/* 顶部全局状态栏：48px 舒展高度，碳黑 #111215 + 发丝线底边 */}
      <header className="sticky top-0 z-40 border-b border-white/[0.08] bg-[#111215]">
        <div className="mx-auto flex h-12 max-w-[1440px] items-center gap-2.5 px-4">
          {/* 左区：精简 Logo + 工作区切换 */}
          <Link to="/" className="flex shrink-0 items-center gap-2 transition-opacity hover:opacity-85">
            <span className="flex h-7 w-7 items-center justify-center rounded-[5px] bg-[#3B82F6]">
              <BrainCircuit size={15} className="text-white" />
            </span>
            <span className="whitespace-nowrap text-[14px] font-semibold tracking-tight text-[#F4F4F5]">
              AlphaMind<span className="ml-1 font-mono text-[12px] font-medium text-[#3B82F6]">OS</span>
            </span>
          </Link>

          <div
            className="ml-1 flex shrink-0 items-center rounded-[5px] border border-white/[0.08] bg-[#181A1F] p-0.5"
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
                    'whitespace-nowrap rounded-[4px] px-2.5 py-1 text-[12.5px] font-medium transition-colors',
                    isSelected
                      ? 'bg-[#3B82F6] text-white'
                      : 'text-[#A1A1AA] hover:text-[#F4F4F5]',
                  )}
                >
                  {meta.shortLabel}
                </button>
              )
            })}
          </div>

          <span className="h-4 w-px shrink-0 bg-white/[0.08]" />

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
                      ? 'border-b-2 border-[#3B82F6] text-[#F4F4F5]'
                      : 'text-[#A1A1AA] hover:text-[#F4F4F5]',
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
                'inline-flex items-center gap-1 whitespace-nowrap rounded-[4px] px-2 py-1 text-[11px] font-medium transition-colors',
                allMenuOpen ? 'bg-[#181A1F] text-[#F4F4F5]' : 'text-[#71717A] hover:bg-[#181A1F] hover:text-[#F4F4F5]',
              )}
            >
              <Grid2X2 className="h-3 w-3" />
              全部
            </button>

            {allMenuOpen && (
              <div
                role="menu"
                className="absolute right-0 top-full mt-1 grid w-[320px] grid-cols-2 gap-3 rounded-[6px] border border-white/[0.12] bg-[#111215] p-3"
              >
                {ALL_MODULE_GROUPS.map((group) => (
                  <div key={group.label}>
                    <div className="mb-1 px-2 text-[10px] font-medium uppercase tracking-wider text-[#71717A]">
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
                              'block rounded-[4px] px-2 py-1 text-[12px] transition-colors',
                              isActive
                                ? 'bg-[#3B82F6]/15 font-medium text-[#60A5FA]'
                                : 'text-[#A1A1AA] hover:bg-[#181A1F] hover:text-[#F4F4F5]',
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

          {/* 中右区：Cmd+K 全局命令栏 + 环境隔离标识 + 心跳延迟 + AI 抽屉 */}
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setCmdOpen(true)}
              className="hidden h-8 w-36 items-center justify-between rounded-[4px] border border-white/[0.08] bg-[#181A1F] px-2.5 text-[12px] text-[#A1A1AA] transition-colors hover:border-white/[0.16] hover:text-[#F4F4F5] xl:flex"
              title="打开全局命令搜索 (Cmd/Ctrl + K)"
            >
              <span className="inline-flex items-center gap-1.5 truncate">
                <Search className="h-3.5 w-3.5" />
                搜索…
              </span>
              <kbd className="rounded-[3px] border border-white/[0.08] bg-[#111215] px-1 font-mono text-[11px]">
                ⌘K
              </kbd>
            </button>

            {/* 环境强隔离标识 */}
            <span
              className={cn(
                'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[4px] border px-2.5 py-1 font-mono text-[11.5px] font-semibold',
                envBadge.cls,
              )}
            >
              <span className={cn('h-1.5 w-1.5 rounded-full', pit.active ? 'bg-[#A1A1AA]' : 'bg-[#3B82F6]')} />
              {envBadge.label}
            </span>

            {/* 本地数据心跳 */}
            <span
              className="hidden shrink-0 items-center gap-1 whitespace-nowrap font-mono text-[11px] text-[#A1A1AA] 2xl:inline-flex"
              title="本地数据源已连接"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-[#10B981]" />
              LOCAL
            </span>

            <button
              type="button"
              onClick={() => setAiOpen(true)}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[4px] border border-[#3B82F6]/35 bg-[#3B82F6]/15 px-2.5 text-[12.5px] font-medium text-[#93C5FD] transition-colors hover:bg-[#3B82F6]/25 hover:text-white"
              title="打开右侧 AI 研究助手（Glass-Box）"
            >
              <Bot className="h-3.5 w-3.5 text-[#3B82F6]" />
              AI 助手
            </button>

            <button
              type="button"
              onClick={() => setGuideOpen(true)}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[4px] border border-white/[0.08] bg-[#181A1F] text-[#A1A1AA] transition-colors hover:border-white/[0.16] hover:text-[#F4F4F5]"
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
        <div className={cn('border-b', teamState.syncStatus === 'conflict' ? 'border-[#F59E0B]/30 bg-[#F59E0B]/10' : 'border-[#F43F5E]/30 bg-[#F43F5E]/10')}>
          <div className={cn('mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-2 px-3 py-1 text-[11px]', teamState.syncStatus === 'conflict' ? 'text-[#FCD34D]' : 'text-[#FDA4AF]')}>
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
        <div className="border-b border-white/[0.06] bg-[#14161B]">
          <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-2 px-3 py-1 text-[11px] text-[#D4D4D8]">
            <div className="flex flex-wrap items-center gap-2">
              <FlaskConical className="h-3.5 w-3.5 shrink-0 text-[#3B82F6]" />
              <span className="font-medium text-[#F4F4F5]">
                当前研究：{activeRun.originalQuery.raw || `#${activeRun.id.slice(-6)}`}
              </span>
              <span className="rounded-[3px] border border-white/[0.10] bg-[#1F2229] px-1.5 py-0.5 text-[10px] text-[#A1A1AA]">
                {RUN_STATUS_ZH[activeRun.status] ?? activeRun.status}
              </span>
              <span className="font-mono text-[10px] text-[#71717A]">
                基准日 {activeRun.asOfDate}
                {activeRunSnapCount > 0 ? ` · 候选 ${activeRunSnapCount} 只` : ''}
              </span>
            </div>
            <div className="flex items-center gap-3 text-[11px]">
              <Link to={`/strategies?runId=${activeRun.id}`} className="text-[#A1A1AA] hover:text-[#F4F4F5]">策略</Link>
              <Link to={`/workbench?runId=${activeRun.id}`} className="text-[#A1A1AA] hover:text-[#F4F4F5]">筛选</Link>
              <Link to={`/backtest?runId=${activeRun.id}`} className="text-[#A1A1AA] hover:text-[#F4F4F5]">回测</Link>
              <button
                type="button"
                onClick={() => {
                  const forked = forkRunForComparison(activeRun.id, { titleSuffix: '对照' })
                  setActiveRunId(forked.id)
                  toast.success(`已创建对照实验 #${forked.id.slice(-6)}，原实验保持冻结不变`)
                  navigate(`/strategies?runId=${forked.id}`)
                }}
                className="inline-flex items-center gap-0.5 font-medium text-[#60A5FA] hover:underline"
              >
                <GitBranch className="h-3 w-3" />
                对照实验
              </button>
              <button
                type="button"
                onClick={() => {
                  setActiveRunId(null)
                  if (urlRunId) navigate(pathname, { replace: true })
                }}
                className="inline-flex items-center gap-0.5 text-[#71717A] hover:text-[#F43F5E]"
              >
                <X className="h-3 w-3" />
                退出研究
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 全局 PIT 时间旅行状态横幅 */}
      {pit.active && (
        <div className="border-b border-[#3B82F6]/25 bg-[#3B82F6]/10">
          <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-2 px-3 py-1 text-[11px] text-[#93C5FD]">
            <div className="flex items-center gap-2">
              <Clock className="h-3.5 w-3.5 shrink-0 text-[#3B82F6]" />
              <span className="font-medium">
                PIT 时间旅行模式 · 基准日 <span className="font-mono font-semibold text-[#F4F4F5]">{pit.asOfDate}</span>
              </span>
              <span className="rounded-[3px] border border-[#3B82F6]/30 bg-[#111215] px-1.5 py-0.5 text-[10px]">
                {pit.pitCapable ? 'PIT 可用（无前视）' : '近似数据'}
              </span>
            </div>
            <div className="flex items-center gap-3">
              <Link to="/pit" className="hover:underline">切换日期</Link>
              <button type="button" onClick={() => setActivePit(null, null)} className="font-medium text-[#F43F5E] hover:underline">
                退出 PIT 模式
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main content */}
      <main className="mx-auto max-w-[1440px] px-3 py-3 sm:px-4">
        <Outlet />
      </main>

      {/* Disclaimer footer */}
      <footer className="border-t border-white/[0.06] bg-[#111215] py-1.5 text-center font-mono text-[10px] text-[#71717A]">
        <span className="inline-flex items-center gap-2">
          <span className="inline-flex items-center gap-1"><span className="inline-block h-1.5 w-1.5 rounded-full bg-[#10B981]" /> 行情:本地快照</span>
          <span className="text-white/10">|</span>
          <span className="inline-flex items-center gap-1"><span className="inline-block h-1.5 w-1.5 rounded-full bg-[#3B82F6]" /> 因子/信号/回测:模型估算</span>
          <span className="text-white/10">|</span>
          <span className="inline-flex items-center gap-1"><span className="inline-block h-1.5 w-1.5 rounded-full bg-[#71717A]" /> 评分/建议:演示参考</span>
        </span>
        <span className="ml-3 text-[#52525B]">不构成投资建议</span>
      </footer>

      <CommandPalette open={cmdOpen} onClose={() => setCmdOpen(false)} onOpenAI={() => setAiOpen(true)} />
      <GuideDrawer open={guideOpen} onClose={() => setGuideOpen(false)} />
      <AIAssistantDrawer open={aiOpen} onClose={() => setAiOpen(false)} activeRunId={activeRun?.id ?? null} />
      <Toaster theme="dark" richColors position="top-center" />
    </div>
  )
}
