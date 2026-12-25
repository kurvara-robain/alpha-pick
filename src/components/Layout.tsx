import { useState, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router'
import { BrainCircuit, Clock, Grid2X2, HelpCircle } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Toaster } from '@/components/ui/sonner'
import GuideDrawer from '@/components/GuideDrawer'
import { getPitContext, setActivePit, subscribePit } from '@/lib/dataSnapshotStore'
import { getTeamState, setActiveRole, subscribeTeamState, type TeamRole } from '@/lib/teamStateStore'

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
    pillActive: string
    navActive: string
    headerBorder: string
    items: NavItem[]
  }
> = {
  manager: {
    shortLabel: '管理',
    fullLabel: '管理视角',
    pillActive: 'bg-amber-500 text-[#1A1A2E]',
    navActive: 'border-b-2 border-amber-400 bg-white/10 text-amber-400',
    headerBorder: 'border-amber-500/40',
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
    pillActive: 'bg-cyan-400 text-[#1A1A2E]',
    navActive: 'border-b-2 border-cyan-400 bg-white/10 text-cyan-300',
    headerBorder: 'border-cyan-500/40',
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
    pillActive: 'bg-violet-500 text-white',
    navActive: 'border-b-2 border-violet-400 bg-white/10 text-violet-300',
    headerBorder: 'border-violet-500/40',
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
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const [pitTick, setPitTick] = useState(0)
  const [guideOpen, setGuideOpen] = useState(false)

  const teamState = useSyncExternalStore(subscribeTeamState, getTeamState)
  const activeRole = teamState.role
  const roleConfig = ROLE_META[activeRole]

  useEffect(() => subscribePit(() => setPitTick((t) => t + 1)), [])
  void pitTick
  const pit = getPitContext()

  // SPA 路由切换自动回到顶部，避免保留上一页滚动偏移导致标题被顶栏遮挡
  useEffect(() => {
    window.scrollTo(0, 0)
  }, [pathname])

  // 分页标题
  const pageTitle = useMemo(() => {
    if (pathname === '/') return `${roleConfig.fullLabel}｜AlphaMind 量化投研`
    for (const g of ALL_MODULE_GROUPS) {
      for (const item of g.items) {
        if (item.to === pathname || pathname.startsWith(item.to + '/')) {
          return `${item.label}｜AlphaMind 量化投研`
        }
      }
    }
    return 'AlphaMind 量化投研'
  }, [pathname, roleConfig.fullLabel])
  useEffect(() => { document.title = pageTitle }, [pageTitle])

  // 点击外部或按 Escape 关闭「全部模块」下拉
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

  // 切换工作区角色：同步切换顶栏专属菜单并立即进入该角色默认主工作台
  const handleSwitchRole = (nextRole: TeamRole) => {
    setActiveRole(nextRole)
    setAllMenuOpen(false)
    if (pathname !== '/') {
      navigate('/')
    }
  }

  return (
    <div className="min-h-screen bg-gray-50 font-sans text-gray-900 antialiased">
      <header className={cn('sticky top-0 z-40 border-b-2 bg-[#1A1A2E] transition-colors', roleConfig.headerBorder)}>
        <div className="mx-auto flex h-12 max-w-7xl items-center gap-2 px-4">
          {/* Brand */}
          <Link to="/" className="flex shrink-0 items-center gap-2 transition-opacity hover:opacity-80">
            <span className="flex h-7 w-7 items-center justify-center rounded bg-amber-500">
              <BrainCircuit size={14} className="text-[#1A1A2E]" />
            </span>
            <span className="whitespace-nowrap text-sm font-bold tracking-wide text-white">
              AlphaMind<span className="ml-1 hidden text-amber-500 sm:inline">量化投研</span>
            </span>
          </Link>

          {/* 工作区角色切换（顶层一级上下文） */}
          <div
            className="ml-2 flex shrink-0 items-center rounded-md border border-gray-700 bg-white/5 p-0.5"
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
                    'whitespace-nowrap rounded px-2.5 py-1 text-[11px] font-semibold transition-colors',
                    isSelected
                      ? meta.pillActive
                      : 'text-gray-400 hover:bg-white/5 hover:text-gray-200',
                  )}
                >
                  {meta.shortLabel}
                </button>
              )
            })}
          </div>

          <span className="mx-1 hidden h-4 w-px shrink-0 bg-gray-700 md:inline-block" />

          {/* 当前角色专属平铺一级菜单 */}
          <nav className="flex h-full min-w-0 items-center overflow-x-auto">
            {roleConfig.items.map((item) => (
              <NavLink
                key={`${activeRole}-${item.to}`}
                to={item.to}
                end={item.to === '/'}
                className={({ isActive }) =>
                  cn(
                    'flex h-full shrink-0 items-center whitespace-nowrap px-3 text-xs font-medium transition-colors',
                    isActive
                      ? roleConfig.navActive
                      : 'text-gray-300 hover:bg-white/5 hover:text-white',
                  )
                }
              >
                {item.label}
              </NavLink>
            ))}
          </nav>

          {/* 全部模块快捷菜单（小团队自由串门入口） */}
          <div ref={allMenuRef} className="relative shrink-0">
            <button
              type="button"
              onClick={() => setAllMenuOpen((v) => !v)}
              aria-haspopup="menu"
              aria-expanded={allMenuOpen}
              className={cn(
                'inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-1 text-xs font-medium transition-colors',
                allMenuOpen
                  ? 'bg-white/10 text-white'
                  : 'text-gray-400 hover:bg-white/5 hover:text-gray-200',
              )}
            >
              <Grid2X2 className="h-3.5 w-3.5" />
              全部
              <svg className={cn('h-2.5 w-2.5 opacity-60 transition-transform', allMenuOpen && 'rotate-180')} viewBox="0 0 10 6">
                <path d="M0 0l5 6 5-6z" fill="currentColor" />
              </svg>
            </button>

            {allMenuOpen && (
              <div
                role="menu"
                className="absolute right-0 top-full mt-1.5 grid w-[340px] grid-cols-2 gap-3 rounded-lg border border-gray-700 bg-[#1A1A2E] p-3 shadow-2xl"
              >
                {ALL_MODULE_GROUPS.map((group) => (
                  <div key={group.label}>
                    <div className="mb-1.5 px-2 text-[10px] font-semibold uppercase tracking-wider text-gray-500">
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
                              'block rounded px-2 py-1 text-xs transition-colors',
                              isActive
                                ? 'bg-amber-500/20 font-medium text-amber-400'
                                : 'text-gray-300 hover:bg-white/5 hover:text-white',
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

          {/* Right side: 使用指南 + 日期 */}
          <div className="ml-auto flex shrink-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => setGuideOpen(true)}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-gray-700 bg-white/5 px-2 py-1 text-[11px] font-medium text-gray-300 transition-colors hover:border-amber-500/60 hover:text-amber-300"
              title="3 分钟新手使用指南"
            >
              <HelpCircle className="h-3.5 w-3.5 text-amber-400" />
              指南
            </button>
            <span className="hidden whitespace-nowrap text-[10px] text-gray-500 xl:inline">
              {new Date().toLocaleDateString('zh-CN', { weekday: 'short', month: 'short', day: 'numeric' })}
            </span>
          </div>
        </div>
      </header>

      {/* 全局 PIT 时间旅行状态横幅 */}
      {pit.active && (
        <div className="border-b border-cyan-200 bg-cyan-50">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-4 py-1.5 text-xs text-cyan-900 sm:px-6">
            <div className="flex items-center gap-2">
              <Clock className="h-3.5 w-3.5 shrink-0 text-cyan-600" />
              <span className="font-medium">
                当前处于 PIT 时间旅行模式 · 数据基准日{' '}
                <span className="font-mono font-semibold">{pit.asOfDate}</span>
              </span>
              <span className="rounded border border-cyan-300 bg-white px-1.5 py-0.5 text-[10px] text-cyan-700">
                {pit.pitCapable ? 'PIT 可用（无前视）' : '近似数据'}
              </span>
            </div>
            <div className="flex items-center gap-3">
              <Link to="/pit" className="text-cyan-700 hover:underline">
                切换日期
              </Link>
              <button
                type="button"
                onClick={() => setActivePit(null, null)}
                className="font-medium text-rose-600 hover:underline"
              >
                退出 PIT 模式
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main content */}
      <main className="mx-auto max-w-7xl px-4 py-4 sm:px-6">
        <Outlet />
      </main>

      {/* Disclaimer footer */}
      <footer className="border-t border-gray-200 bg-white py-2 text-center text-[10px] text-gray-400">
        <span className="inline-flex items-center gap-2">
          <span className="inline-flex items-center gap-1"><span className="inline-block w-2 h-2 rounded-full bg-emerald-400" /> 行情:实时</span>
          <span className="text-gray-300">|</span>
          <span className="inline-flex items-center gap-1"><span className="inline-block w-2 h-2 rounded-full bg-amber-400" /> 因子/信号/回测:模型估算</span>
          <span className="text-gray-300">|</span>
          <span className="inline-flex items-center gap-1"><span className="inline-block w-2 h-2 rounded-full bg-gray-300" /> 评分/建议:演示参考</span>
        </span>
        <span className="ml-3 text-gray-300">不构成投资建议</span>
      </footer>

      <GuideDrawer open={guideOpen} onClose={() => setGuideOpen(false)} />
      <Toaster richColors position="top-center" />
    </div>
  )
}
