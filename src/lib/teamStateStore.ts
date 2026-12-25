// ─────────────────────────────────────────────────────────────
// 小团队协作状态管理（三角色视角 + 投研提案 + 因子/策略上架注册表）
// 本地 localStorage 即时生效 + 自动同步至服务端 .runtime/team-state.json
// ─────────────────────────────────────────────────────────────
import type { UniverseStock } from './marketData'
import { uid } from './store'

export type TeamRole = 'manager' | 'researcher' | 'developer'

export type ProposalStatus = 'pending' | 'approved' | 'adopted' | 'rejected'

export interface ProposalCandidate {
  code: string
  name: string
  benchmarkPrice: number
}

export interface ResearchProposal {
  id: string
  title: string
  kind: 'run' | 'research' | 'watchlist'
  author: string
  createdAt: string
  status: ProposalStatus
  summary: string
  runId?: string
  candidateSnapshotId?: string
  configHash?: string
  stockCode?: string
  stockName?: string
  evidenceCount: number
  backtestSummary?: {
    totalReturn: number
    maxDrawdown: number
    sharpe: number
  }
  candidates: ProposalCandidate[]
  adoptedPortfolioId?: string
  reviewNote?: string
  reviewedAt?: string
  isDemo?: boolean
}

export interface RegistryEntry {
  status: 'lab' | 'published'
  version: string
  updatedAt: string
}

export interface TeamState {
  role: TeamRole
  proposals: ResearchProposal[]
  factorRegistry: Record<string, RegistryEntry>
  strategyRegistry: Record<string, RegistryEntry>
  updatedAt: string
}

const KEY = 'alphamind_team_state_v1'
const ROLE_KEY = 'alphamind_active_role_v1'
const listeners = new Set<() => void>()

const DEFAULT_STATE: TeamState = {
  role: 'researcher',
  proposals: [],
  factorRegistry: {},
  strategyRegistry: {},
  updatedAt: '',
}

let cache: { raw: string | null; value: TeamState } | null = null

function notify() {
  for (const fn of listeners) fn()
}

function readLocal(): TeamState {
  try {
    const raw = localStorage.getItem(KEY)
    if (cache && cache.raw === raw) return cache.value
    const savedRole = localStorage.getItem(ROLE_KEY) as TeamRole | null
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<TeamState>
      const value: TeamState = {
        role: savedRole ?? parsed.role ?? 'researcher',
        proposals: Array.isArray(parsed.proposals) ? parsed.proposals : [],
        factorRegistry: parsed.factorRegistry ?? {},
        strategyRegistry: parsed.strategyRegistry ?? {},
        updatedAt: parsed.updatedAt ?? '',
      }
      cache = { raw, value }
      return value
    }
    const fallback: TeamState = {
      ...DEFAULT_STATE,
      role: savedRole ?? 'researcher',
    }
    cache = { raw: null, value: fallback }
    return fallback
  } catch {
    return { ...DEFAULT_STATE }
  }
}

function syncToServer(state: TeamState): void {
  if (typeof fetch === 'undefined') return
  void fetch('/api/team-state', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(state),
  }).catch(() => {
    // 非 dev/preview 环境静默降级为纯 localStorage
  })
}

function saveLocal(next: TeamState, sync = true): TeamState {
  const stamped: TeamState = { ...next, updatedAt: new Date().toISOString() }
  const raw = JSON.stringify(stamped)
  try {
    localStorage.setItem(KEY, raw)
    localStorage.setItem(ROLE_KEY, stamped.role)
  } catch {
    /* ignore */
  }
  cache = { raw, value: stamped }
  notify()
  if (sync) syncToServer(stamped)
  return stamped
}

export function getTeamState(): TeamState {
  return readLocal()
}

export function subscribeTeamState(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** 启动时从服务端 .runtime/team-state.json 恢复共享状态（若服务端更新则覆盖本地） */
export async function hydrateTeamStateFromServer(): Promise<void> {
  if (typeof fetch === 'undefined') return
  try {
    const res = await fetch('/api/team-state')
    if (!res.ok) return
    const data = (await res.json()) as Partial<TeamState> & { empty?: boolean }
    if (data.empty || !data.updatedAt) return
    const local = readLocal()
    if (!local.updatedAt || data.updatedAt > local.updatedAt) {
      saveLocal(
        {
          role: local.role, // 保留本机当前选中的角色视角
          proposals: Array.isArray(data.proposals) ? data.proposals : local.proposals,
          factorRegistry: data.factorRegistry ?? local.factorRegistry,
          strategyRegistry: data.strategyRegistry ?? local.strategyRegistry,
          updatedAt: data.updatedAt,
        },
        false,
      )
    }
  } catch {
    /* ignore */
  }
}

export function setActiveRole(role: TeamRole): void {
  const cur = readLocal()
  if (cur.role === role) return
  try {
    localStorage.setItem(ROLE_KEY, role)
  } catch {
    /* ignore */
  }
  saveLocal({ ...cur, role }, false)
}

export function submitProposal(
  input: Omit<ResearchProposal, 'id' | 'createdAt' | 'status'>,
): ResearchProposal {
  const cur = readLocal()
  const proposal: ResearchProposal = {
    ...input,
    id: `prop-${uid()}`,
    createdAt: new Date().toISOString(),
    status: 'pending',
  }
  saveLocal({ ...cur, proposals: [proposal, ...cur.proposals] })
  return proposal
}

export function reviewProposal(
  id: string,
  status: ProposalStatus,
  opts?: { reviewNote?: string; adoptedPortfolioId?: string },
): void {
  const cur = readLocal()
  const proposals = cur.proposals.map((p) =>
    p.id === id
      ? {
          ...p,
          status,
          reviewNote: opts?.reviewNote ?? p.reviewNote,
          adoptedPortfolioId: opts?.adoptedPortfolioId ?? p.adoptedPortfolioId,
          reviewedAt: new Date().toISOString(),
        }
      : p,
  )
  saveLocal({ ...cur, proposals })
}

export function deleteProposal(id: string): void {
  const cur = readLocal()
  saveLocal({ ...cur, proposals: cur.proposals.filter((p) => p.id !== id) })
}

/** 查询因子发布状态：公开因子默认 published，自研因子默认 lab */
export function getFactorPublishStatus(
  factorId: string,
  source?: string,
  state?: TeamState,
): RegistryEntry {
  const reg = (state ?? readLocal()).factorRegistry[factorId]
  if (reg) return reg
  return {
    status: source === 'self' ? 'lab' : 'published',
    version: 'v1.0',
    updatedAt: '',
  }
}

export function setFactorPublishStatus(
  factorId: string,
  status: 'lab' | 'published',
  nextVersion?: string,
): void {
  const cur = readLocal()
  const prev = cur.factorRegistry[factorId]
  const version = nextVersion ?? (prev ? bumpMinor(prev.version) : 'v1.0')
  saveLocal({
    ...cur,
    factorRegistry: {
      ...cur.factorRegistry,
      [factorId]: { status, version, updatedAt: new Date().toISOString() },
    },
  })
}

export function getStrategyPublishStatus(
  strategyId: string,
  state?: TeamState,
): RegistryEntry {
  const reg = (state ?? readLocal()).strategyRegistry[strategyId]
  if (reg) return reg
  return { status: 'published', version: 'v1.0', updatedAt: '' }
}

export function setStrategyPublishStatus(
  strategyId: string,
  status: 'lab' | 'published',
): void {
  const cur = readLocal()
  const prev = cur.strategyRegistry[strategyId]
  saveLocal({
    ...cur,
    strategyRegistry: {
      ...cur.strategyRegistry,
      [strategyId]: {
        status,
        version: prev ? bumpMinor(prev.version) : 'v1.0',
        updatedAt: new Date().toISOString(),
      },
    },
  })
}

function bumpMinor(ver: string): string {
  const m = ver.match(/^v(\d+)\.(\d+)$/)
  if (!m) return 'v1.1'
  return `v${m[1]}.${Number(m[2]) + 1}`
}

/** 一键注入本地演示提案（用于 5 分钟展示不冷场，随时可一键清空） */
export function seedDemoProposals(universe: UniverseStock[]): void {
  const cur = readLocal()
  if (cur.proposals.some((p) => p.isDemo)) return

  const pick = (codes: string[]) =>
    codes
      .map((c) => universe.find((u) => u.code === c || u.code.startsWith(c)))
      .filter((u): u is UniverseStock => Boolean(u))
      .map((u) => ({ code: u.code, name: u.name, benchmarkPrice: u.price }))

  const valuePicks = pick(['600519', '600036', '000858', '601318'])
  const techPicks = pick(['300750', '002594', '600276'])

  const demoList: ResearchProposal[] = [
    {
      id: `prop-demo-1`,
      title: '低估值高 ROE 防御核心池（Q4 调仓提案）',
      kind: 'run',
      author: '研究员 · 林',
      createdAt: new Date(Date.now() - 2 * 3600 * 1000).toISOString(),
      status: 'pending',
      summary: 'PE<20 且 ROE>15%，剔除 ST 与低流动性标的；近 1 年等权回测年化 +14.6%，最大回撤 -12.4%，夏普 1.18。',
      configHash: 'demo8f3a91c2',
      evidenceCount: 5,
      backtestSummary: { totalReturn: 14.6, maxDrawdown: -12.4, sharpe: 1.18 },
      candidates: valuePicks.length > 0 ? valuePicks : [
        { code: '600519.SH', name: '贵州茅台', benchmarkPrice: 1520 },
        { code: '600036.SH', name: '招商银行', benchmarkPrice: 38.5 },
      ],
      isDemo: true,
    },
    {
      id: `prop-demo-2`,
      title: '贵州茅台（600519.SH）中金价值框架深度跟踪',
      kind: 'research',
      author: '研究员 · 陈',
      createdAt: new Date(Date.now() - 26 * 3600 * 1000).toISOString(),
      status: 'approved',
      summary: '综合评分 63/100（推荐），ROE 处于全市场 99% 分位，短期 20 日动量转强，无流动性与亏损排雷风险。',
      stockCode: '600519.SH',
      stockName: '贵州茅台',
      evidenceCount: 5,
      candidates: techPicks.length > 0 ? techPicks.slice(0, 1) : [
        { code: '600519.SH', name: '贵州茅台', benchmarkPrice: 1520 },
      ],
      reviewNote: '逻辑扎实，先标记采纳观察，逢回调分批建仓。',
      reviewedAt: new Date(Date.now() - 20 * 3600 * 1000).toISOString(),
      isDemo: true,
    },
  ]

  saveLocal({ ...cur, proposals: [...demoList, ...cur.proposals] })
}

export function clearDemoProposals(): void {
  const cur = readLocal()
  saveLocal({ ...cur, proposals: cur.proposals.filter((p) => !p.isDemo) })
}
