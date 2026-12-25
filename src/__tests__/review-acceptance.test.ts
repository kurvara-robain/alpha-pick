import { describe, expect, it, beforeEach } from 'vitest'
import {
  createDraftRun,
  forkRunForComparison,
  getRun,
  markRunReady,
  updateRunConfiguration,
  buildScreeningSpec,
  snapshotStrategies,
  snapshotFactors,
} from '@/lib/experimentRun'
import { mergeTeamStates, normalizeResearchProposal, type ResearchProposal, type TeamState } from '@/lib/teamStateStore'
import { detectAmbiguousTerms } from '@/components/AIAssistantDrawer'
import { buildBacktestMarkdown } from '@/lib/reportExporter'
import type { BacktestResult, Strategy } from '@/lib/types'

describe('评审报告核心验收测试', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('1. 冻结 Run 创建对照实验：生成新 Run 且不修改原 Run 配置与哈希', () => {
    const baseStrat: Strategy = {
      id: 'st-1',
      name: '低估值价值',
      description: 'PE<20',
      kind: 'fixed',
      enabled: true,
      conditions: [{ field: 'pe', op: '<', value: 20, raw: 'PE<20' }],
      unsupported: [],
      source: 'nl',
      createdAt: '2026-12-25T00:00:00Z',
    }
    const runA = createDraftRun({ raw: '低估值测试' }, '2026-12-25')
    updateRunConfiguration(
      runA.id,
      buildScreeningSpec('2026-12-25', [baseStrat], []),
      snapshotStrategies([baseStrat]),
      snapshotFactors([]),
      { mode: 'score', description: '低估值' },
    )
    const frozenA = markRunReady(runA.id)

    const runB = forkRunForComparison(frozenA.id, {
      titleSuffix: '去掉小市值',
      extraConditions: [{ field: 'mktCap', op: '>', value: 100, raw: '总市值>100亿' }],
    })

    expect(runB.id).not.toBe(frozenA.id)
    expect(runB.status).toBe('draft')
    expect(runB.configHash).not.toBe(frozenA.configHash)
    expect(runB.strategySnapshots[0].conditions).toHaveLength(2)

    // 原冻结 Run 毫发无损
    const refetchA = getRun(frozenA.id)!
    expect(refetchA.status).toBe('ready')
    expect(refetchA.configHash).toBe(frozenA.configHash)
    expect(refetchA.strategySnapshots[0].conditions).toHaveLength(1)
  })

  it('2. 团队状态并发合并：两人分别提交不同提案，合并后均保留且不互相覆盖', () => {
    const base: TeamState = {
      role: 'researcher',
      activeRunId: null,
      revision: 1,
      proposals: [
        {
          id: 'p-local',
          title: '研究员A的提案',
          kind: 'run',
          author: 'A',
          createdAt: '2026-12-25T10:00:00Z',
          status: 'pending',
          summary: 'A',
          evidenceCount: 3,
          candidates: [],
        },
      ],
      factorRegistry: {
        'f-1': { status: 'published', version: 'v1.1', updatedAt: '2026-12-25T10:01:00Z' },
      },
      strategyRegistry: {},
      updatedAt: '2026-12-25T10:01:00Z',
      syncStatus: 'idle',
      syncError: null,
    }

    const server: Partial<TeamState> = {
      revision: 2,
      proposals: [
        {
          id: 'p-server',
          title: '研究员B的提案',
          kind: 'research',
          author: 'B',
          createdAt: '2026-12-25T10:02:00Z',
          status: 'approved',
          summary: 'B',
          evidenceCount: 4,
          candidates: [],
        },
      ],
      factorRegistry: {
        'f-2': { status: 'lab', version: 'v1.0', updatedAt: '2026-12-25T10:02:00Z' },
      },
    }

    const merged = mergeTeamStates(base, server)
    expect(merged.revision).toBe(2)
    expect(merged.proposals.map((p) => p.id).sort()).toEqual(['p-local', 'p-server'])
    expect(merged.factorRegistry['f-1']?.status).toBe('published')
    expect(merged.factorRegistry['f-2']?.status).toBe('lab')
  })

  it('3. AI 研究助手模糊表述识别：识别“去掉小市值/稳定/估值合理”并给出可量化口径', () => {
    const hints = detectAmbiguousTerms('去掉小市值、盈利稳定且估值合理的股票')
    const terms = hints.map((h) => h.term)
    expect(terms).toContain('去掉小市值')
    expect(terms).toContain('稳定')
    expect(terms).toContain('估值合理')
    expect(hints.find((h) => h.term === '去掉小市值')?.condition?.field).toBe('mktCap')
  })

  it('4. 回测汇报稿导出：包含口径说明、核心指标与免责声明', () => {
    const mockResult: BacktestResult = {
      id: 'bt-1',
      config: {
        moduleName: '低估值价值 × ROE质量',
        strategyIds: ['st-1'],
        factorIds: ['f-roe'],
        startDate: '2025-06-01',
        endDate: '2025-12-01',
        rebalance: 'monthly',
        capital: 1_000_000,
      },
      credibility: 'research',
      metrics: {
        totalReturn: 24.5,
        annualReturn: 52.1,
        maxDrawdown: -11.3,
        sharpe: 1.85,
        winRate: 66.7,
        turnover: 120,
      },
      curve: [],
      periods: [{ period: '2025-06 第1期', picks: ['贵州茅台', '招商银行'] }],
      createdAt: '2026-12-25T12:00:00Z',
    }
    const md = buildBacktestMarkdown(mockResult)
    expect(md).toContain('低估值价值 × ROE质量')
    expect(md).toContain('+24.5%')
    expect(md).toContain('贵州茅台')
    expect(md).toContain('不构成投资建议')
  })
})

it('uses the research stock code for legacy proposals without borrowing another stock’s cost basis', () => {
  const proposal: ResearchProposal = {
    id: 'legacy-research', title: '贵州茅台深度跟踪', kind: 'research',
    author: '研究员', createdAt: '2026-12-25', status: 'approved',
    summary: '', stockCode: '600519.SH', stockName: '贵州茅台', evidenceCount: 0,
    candidates: [{ code: '300750.SZ', name: '宁德时代', benchmarkPrice: 288 }],
  }
  expect(normalizeResearchProposal(proposal).candidates).toEqual([
    { code: '600519.SH', name: '贵州茅台', benchmarkPrice: 0 },
  ])
  const matched = { ...proposal, candidates: [
    ...proposal.candidates, { code: '600519.SH', name: '贵州茅台', benchmarkPrice: 1520 },
  ] }
  expect(normalizeResearchProposal(matched).candidates[0].benchmarkPrice).toBe(1520)
  expect(normalizeResearchProposal({ ...proposal, kind: 'run' }).candidates).toBe(proposal.candidates)
})
