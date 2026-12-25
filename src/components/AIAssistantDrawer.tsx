import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router'
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Code2,
  GitBranch,
  HelpCircle,
  Loader2,
  Send,
  Sparkles,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { parseStrategyNL, seedRunFromNL, type ParseResult } from '@/lib/api'
import { createDraftRun, forkRunForComparison, getRun } from '@/lib/experimentRun'
import { getPitContext } from '@/lib/dataSnapshotStore'
import { todayAsOfDate } from '@/lib/nlRouting'
import { setActiveRunId } from '@/lib/teamStateStore'
import type { StrategyCondition } from '@/lib/types'

interface AmbiguousHint {
  term: string
  suggestion: string
  condition?: StrategyCondition
}

const AMBIGUOUS_PATTERNS: { re: RegExp; term: string; suggestion: string; condition?: StrategyCondition }[] = [
  {
    re: /去掉小市值|剔除小市值|排除小市值|大中盘/,
    term: '去掉小市值',
    suggestion: '建议明确口径为「总市值 > 100 亿」',
    condition: { field: 'mktCap', op: '>', value: 100, raw: '去掉小市值（总市值>100亿）' },
  },
  {
    re: /稳定/,
    term: '稳定',
    suggestion: '“稳定”属于主观口径，建议明确为「ROE > 10% 且 连续4季度经营现金流为正」',
  },
  {
    re: /良好|优质|健康/,
    term: '良好 / 优质',
    suggestion: '“良好”需量化为具体财务阈值（如经营现金流为正、PE < 25）',
  },
  {
    re: /合理估值|估值合理/,
    term: '估值合理',
    suggestion: '建议明确为「市盈率 5 ~ 25」或「市净率 < 3」',
    condition: { field: 'pe', op: 'between', value: [5, 25], raw: '估值合理（PE 5~25）' },
  },
]

const QUICK_PROMPTS = [
  '去掉小市值股票后表现如何',
  '增加连续4季度经营现金流为正',
  '把市盈率不超过15且换手率小于3%',
  '行业包含半导体、ROE大于15%、剔除ST',
]

export function detectAmbiguousTerms(text: string): AmbiguousHint[] {
  const hints: AmbiguousHint[] = []
  for (const p of AMBIGUOUS_PATTERNS) {
    if (p.re.test(text)) {
      hints.push({ term: p.term, suggestion: p.suggestion, condition: p.condition })
    }
  }
  return hints
}

export default function AIAssistantDrawer({
  open,
  onClose,
  activeRunId,
}: {
  open: boolean
  onClose: () => void
  activeRunId: string | null
}) {
  const navigate = useNavigate()
  const [input, setInput] = useState('')
  const [parsing, setParsing] = useState(false)
  const [parsed, setParsed] = useState<ParseResult | null>(null)
  const [ambiguous, setAmbiguous] = useState<AmbiguousHint[]>([])
  const [ackUnsupported, setAckUnsupported] = useState(false)
  const [showRawJson, setShowRawJson] = useState(false)

  const activeRun = activeRunId ? getRun(activeRunId) : null

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  if (!open) return null

  const analyze = async (rawText?: string) => {
    const text = (rawText ?? input).trim()
    if (!text || parsing) return
    setParsing(true)
    try {
      const res = await parseStrategyNL(text)
      const hints = detectAmbiguousTerms(text)
      // 合并模糊词的可量化建议条件（去重）
      const extraConds: StrategyCondition[] = [...res.conditions]
      for (const h of hints) {
        if (h.condition && !extraConds.some((c) => c.field === h.condition?.field && c.op === h.condition?.op)) {
          extraConds.push(h.condition)
        }
      }
      setParsed({ ...res, conditions: extraConds })
      setAmbiguous(hints)
      setAckUnsupported(false)
    } finally {
      setParsing(false)
    }
  }

  const handleConfirmRun = async () => {
    if (!parsed || parsed.conditions.length === 0) return
    if (activeRun) {
      const forked = forkRunForComparison(activeRun.id, {
        titleSuffix: input.trim().slice(0, 14) || 'AI对照',
        extraConditions: parsed.conditions,
      })
      setActiveRunId(forked.id)
      toast.success(`已基于原研究创建对照实验 #${forked.id.slice(-6)}（原实验保持冻结不变）`)
      onClose()
      navigate(`/workbench?runId=${forked.id}`)
      return
    }
    const pit = getPitContext()
    const asOfDate = pit.active && pit.asOfDate ? pit.asOfDate : todayAsOfDate()
    const run = createDraftRun({ raw: input.trim() }, asOfDate)
    await seedRunFromNL(run.id, input.trim(), run.asOfDate)
    setActiveRunId(run.id)
    toast.success(`已创建新研究任务 #${run.id.slice(-6)}`)
    onClose()
    navigate(`/workbench?runId=${run.id}`)
  }

  return (
    <>
      <div className="fixed inset-0 z-50 bg-black/25" onClick={onClose} />
      <aside
        aria-label="AI 研究助手"
        className="fixed right-0 top-0 z-50 flex h-full w-full max-w-[390px] flex-col border-l border-white/[0.08] bg-[#111215] text-[#F4F4F5]"
      >
        {/* 头部 */}
        <div className="flex h-10 items-center justify-between border-b border-white/[0.06] bg-[#181A1F] px-3.5 text-[#F4F4F5]">
          <div className="flex items-center gap-2">
            <Bot className="h-3.5 w-3.5 text-[#3B82F6]" />
            <span className="text-[12px] font-semibold">AI 研究助手</span>
            <Badge variant="outline" className="rounded-[3px] border-[#3B82F6]/35 bg-[#3B82F6]/15 text-[10px] text-[#93C5FD]">
              Glass-Box
            </Badge>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭 AI 助手"
            className="rounded-[4px] p-1 text-[#71717A] hover:bg-white/[0.06] hover:text-[#F4F4F5]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* 内容区 */}
        <div className="flex-1 space-y-4 overflow-y-auto p-4 text-xs">
          {/* 当前上下文 */}
          <div className="rounded-lg border border-gray-200 bg-[#F5F7FA] p-3">
            <div className="font-semibold text-gray-800">
              {activeRun ? `当前关联研究：${activeRun.originalQuery.raw}` : '未关联进行中的研究'}
            </div>
            <p className="mt-1 text-[11px] text-gray-500">
              {activeRun
                ? `基准日 ${activeRun.asOfDate} · 追问条件将自动生成「对照实验」，绝不覆盖原结果。`
                : '输入研究假设，助手会拆解为可检查的结构化条件并标明缺失口径，由您确认后执行。'}
            </p>
          </div>

          {/* 快捷追问 */}
          <div>
            <div className="mb-1.5 text-[11px] font-medium text-gray-500">快捷追问 / 对照实验：</div>
            <div className="flex flex-wrap gap-1.5">
              {QUICK_PROMPTS.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => {
                    setInput(q)
                    void analyze(q)
                  }}
                  className="rounded-full border border-gray-200 bg-white px-2.5 py-1 text-[11px] text-gray-600 hover:border-[#175CD3]/40 hover:bg-blue-50 hover:text-[#175CD3]"
                >
                  {q}
                </button>
              ))}
            </div>
          </div>

          {/* 输入框 */}
          <div className="space-y-2">
            <Textarea
              rows={3}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="例：去掉小市值股票后表现如何？或：沪深300中ROE大于15%、估值合理、现金流良好"
              className="border-gray-300 bg-white text-xs"
            />
            <Button
              onClick={() => void analyze()}
              disabled={parsing || !input.trim()}
              className="w-full bg-[#175CD3] text-xs text-white hover:bg-[#1849A9]"
            >
              {parsing ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Sparkles className="mr-1.5 h-3.5 w-3.5" />}
              {parsing ? '拆解研究口径中…' : '解析并检查研究条件'}
            </Button>
          </div>

          {/* 结构化检查结果 + Glass-Box 执行步骤时间轴 */}
          {parsed && (
            <div className="space-y-3 rounded-[6px] border border-white/[0.08] bg-[#181A1F] p-3">
              {/* Glass-Box 步骤时间轴 */}
              <div className="space-y-1 border-b border-white/[0.06] pb-2.5 text-[11px]">
                <div className="flex items-center justify-between text-[10px] font-medium uppercase tracking-wider text-[#71717A]">
                  <span>Glass-Box 执行步骤</span>
                  <button
                    type="button"
                    onClick={() => setShowRawJson((v) => !v)}
                    className="inline-flex items-center gap-1 text-[#60A5FA] hover:underline"
                  >
                    <Code2 className="h-3 w-3" />
                    {showRawJson ? '隐藏 JSON' : '查看原始 JSON'}
                    {showRawJson ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                  </button>
                </div>
                <div className="flex items-center gap-1.5 text-[#D4D4D8]">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#10B981]" />
                  <span>① 规则拆解完成 · 识别 {parsed.conditions.length} 条可执行条件</span>
                </div>
                <div className="flex items-center gap-1.5 text-[#D4D4D8]">
                  <span className={`h-1.5 w-1.5 rounded-full ${ambiguous.length > 0 ? 'bg-[#3B82F6]' : 'bg-[#10B981]'}`} />
                  <span>② 含糊口径核查 · {ambiguous.length > 0 ? `发现 ${ambiguous.length} 处待确认口径` : '无含糊表述'}</span>
                </div>
                <div className="flex items-center gap-1.5 text-[#D4D4D8]">
                  <span className={`h-1.5 w-1.5 rounded-full ${parsed.unsupported.length > 0 ? 'bg-[#F59E0B]' : 'bg-[#10B981]'}`} />
                  <span>③ 字段白名单校验 · {parsed.unsupported.length > 0 ? `${parsed.unsupported.length} 项未支持（需人工确认）` : '全部字段支持'}</span>
                </div>
                {showRawJson && (
                  <pre className="mt-2 max-h-36 overflow-auto rounded-[4px] border border-white/[0.06] bg-[#09090B] p-2 font-mono text-[10px] text-[#A1A1AA]">
                    {JSON.stringify(parsed.conditions, null, 2)}
                  </pre>
                )}
              </div>

              {/* 1. 已识别可执行条件 */}
              <div>
                <div className="mb-1.5 flex items-center gap-1.5 font-semibold text-gray-800">
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                  已识别可执行条件（{parsed.conditions.length}）
                </div>
                {parsed.conditions.length === 0 ? (
                  <p className="text-[11px] text-gray-500">未识别出可执行条件，请补充具体指标阈值。</p>
                ) : (
                  <div className="space-y-1.5">
                    {parsed.conditions.map((c, idx) => (
                      <div key={idx} className="flex items-center justify-between gap-2 rounded border border-gray-200 bg-white px-2.5 py-1.5">
                        <span className="font-mono text-[11px] font-medium text-[#175CD3]">
                          {c.field} {c.op} {Array.isArray(c.value) ? c.value.join('~') : String(c.value)}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-right text-[10px] text-gray-400">{c.raw}</span>
                        <button
                          type="button"
                          onClick={() =>
                            setParsed((prev) =>
                              prev ? { ...prev, conditions: prev.conditions.filter((_, i) => i !== idx) } : prev,
                            )
                          }
                          aria-label="删除该条件"
                          className="text-gray-400 hover:text-rose-500"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* 2. 模糊表述待确认口径 */}
              {ambiguous.length > 0 && (
                <div className="rounded-lg border border-blue-200 bg-blue-50 p-2.5">
                  <div className="mb-1 flex items-center gap-1 font-semibold text-blue-900">
                    <HelpCircle className="h-3.5 w-3.5 text-[#175CD3]" />
                    待确认口径（含糊表述）
                  </div>
                  <ul className="space-y-1 text-[11px] text-blue-800">
                    {ambiguous.map((a, i) => (
                      <li key={i}>
                        <strong>「{a.term}」</strong>：{a.suggestion}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* 3. 缺失数据 / 暂不支持 */}
              {parsed.unsupported.length > 0 && (
                <div className="rounded-lg border border-amber-300 bg-amber-50 p-2.5">
                  <div className="mb-1 flex items-center gap-1 font-semibold text-amber-900">
                    <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
                    缺少数据 / 暂不支持（不会静默跳过）
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {parsed.unsupported.map((u, i) => (
                      <Badge key={i} variant="outline" className="border-amber-400 bg-white text-[10px] text-amber-800">
                        {u}
                      </Badge>
                    ))}
                  </div>
                  <label className="mt-2 flex cursor-pointer items-center gap-1.5 text-[11px] text-amber-900">
                    <input
                      type="checkbox"
                      checked={ackUnsupported}
                      onChange={(e) => setAckUnsupported(e.target.checked)}
                    />
                    我已确认上述未支持片段不会参与计算，仅按已识别条件执行
                  </label>
                </div>
              )}

              {/* 确认执行（R08/T25: 存在未支持条件时必须显式勾选确认，禁止静默跳过） */}
              {parsed.conditions.length > 0 && (
                <Button
                  disabled={parsed.unsupported.length > 0 && !ackUnsupported}
                  onClick={() => void handleConfirmRun()}
                  className="w-full bg-emerald-600 text-xs text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  {activeRun ? <GitBranch className="mr-1.5 h-3.5 w-3.5" /> : <Send className="mr-1.5 h-3.5 w-3.5" />}
                  {activeRun ? '确认并生成对照实验（保留原研究）' : '确认并创建新研究任务'}
                </Button>
              )}
            </div>
          )}
        </div>
      </aside>
    </>
  )
}
