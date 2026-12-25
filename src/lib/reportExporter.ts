// ─────────────────────────────────────────────────────────────
// 汇报稿一键导出工具（Markdown 下载 + 排版美观的打印 / 另存为 PDF）
// 支持：管理者投委会汇报、回测分析汇报、个股深度投研汇报
// ─────────────────────────────────────────────────────────────
import type { BacktestResult } from './types'
import type { ResearchReport } from './researchTypes'
import type { ResearchProposal } from './teamStateStore'

function triggerDownload(filename: string, content: string, mime = 'text/markdown;charset=utf-8') {
  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** 轻量将 Markdown 转为可打印 HTML 并拉起浏览器打印（可另存为 PDF） */
export function openPrintableReport(title: string, markdown: string): void {
  const win = window.open('', '_blank', 'width=900,height=760')
  if (!win) {
    // 浏览器拦截弹窗时降级为直接下载 Markdown
    triggerDownload(`${title}.md`, markdown)
    return
  }
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  const htmlParts: string[] = []
  let inList = false

  const closeList = () => {
    if (inList) {
      htmlParts.push('</ul>')
      inList = false
    }
  }

  const inline = (s: string) =>
    escapeHtml(s)
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/`([^`]+)`/g, '<code>$1</code>')

  for (const raw of lines) {
    const line = raw.trim()
    if (!line) {
      closeList()
      continue
    }
    if (/^---+$/.test(line)) {
      closeList()
      htmlParts.push('<hr />')
      continue
    }
    const hm = line.match(/^(#{1,3})\s+(.+)$/)
    if (hm) {
      closeList()
      const tag = `h${hm[1].length}`
      htmlParts.push(`<${tag}>${inline(hm[2])}</${tag}>`)
      continue
    }
    if (line.startsWith('>')) {
      closeList()
      htmlParts.push(`<blockquote>${inline(line.replace(/^>\s?/, ''))}</blockquote>`)
      continue
    }
    if (/^[-*]\s+/.test(line)) {
      if (!inList) {
        htmlParts.push('<ul>')
        inList = true
      }
      htmlParts.push(`<li>${inline(line.replace(/^[-*]\s+/, ''))}</li>`)
      continue
    }
    closeList()
    htmlParts.push(`<p>${inline(line)}</p>`)
  }
  closeList()

  win.document.write(`<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(title)}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif; max-width: 780px; margin: 32px auto; padding: 0 20px; color: #111827; line-height: 1.7; font-size: 13px; }
  h1 { font-size: 20px; border-bottom: 2px solid #f59e0b; padding-bottom: 8px; margin-bottom: 16px; }
  h2 { font-size: 15px; margin-top: 22px; border-left: 3px solid #f59e0b; padding-left: 8px; }
  h3 { font-size: 13px; margin-top: 14px; color: #374151; }
  blockquote { margin: 10px 0; padding: 8px 12px; background: #fffbeb; border-left: 3px solid #f59e0b; color: #78350f; font-size: 12px; }
  ul { padding-left: 20px; margin: 8px 0; }
  li { margin: 4px 0; }
  code { background: #f3f4f6; padding: 1px 4px; border-radius: 3px; font-family: ui-monospace, monospace; font-size: 12px; }
  hr { border: 0; border-top: 1px solid #e5e7eb; margin: 18px 0; }
  .toolbar { display: flex; gap: 8px; margin-bottom: 18px; }
  .toolbar button { padding: 6px 14px; border-radius: 6px; border: 1px solid #d1d5db; background: #fff; cursor: pointer; font-size: 12px; }
  .toolbar button.primary { background: #f59e0b; border-color: #f59e0b; color: #fff; font-weight: 600; }
  @media print { .toolbar { display: none; } body { margin: 0; } }
</style>
</head>
<body>
  <div class="toolbar">
    <button class="primary" onclick="window.print()">打印 / 另存为 PDF</button>
    <button onclick="window.close()">关闭</button>
  </div>
  ${htmlParts.join('\n')}
</body>
</html>`)
  win.document.close()
}

export function buildBacktestMarkdown(result: BacktestResult): string {
  const m = result.metrics
  const modeLabel =
    result.credibility === 'research'
      ? '交易仿真 / 逐期重筛回测（含 T+1、滑点与费用）'
      : '固定组合历史回放（等权再平衡）'
  const lines = [
    `# AlphaMind 回测汇报 · ${result.config.moduleName}`,
    '',
    `> 生成时间：${new Date(result.createdAt).toLocaleString('zh-CN')} · 口径：**${modeLabel}**`,
    '',
    '## 一、回测配置',
    `- 回测区间：\`${result.config.startDate}\` ~ \`${result.config.endDate}\``,
    `- 调仓频率：${result.config.rebalance === 'weekly' ? '每周调仓' : '每月调仓'}`,
    `- 初始资金：¥${result.config.capital.toLocaleString('zh-CN')}`,
    '',
    '## 二、核心绩效指标',
    `- 累计收益：**${m.totalReturn >= 0 ? '+' : ''}${m.totalReturn.toFixed(1)}%**`,
    `- 年化收益：**${m.annualReturn >= 0 ? '+' : ''}${m.annualReturn.toFixed(1)}%**`,
    `- 最大回撤：**${m.maxDrawdown.toFixed(1)}%**`,
    `- 夏普比率：**${m.sharpe.toFixed(2)}**`,
    `- 胜率：${m.winRate.toFixed(1)}% · 年化换手率：${m.turnover}%`,
    '',
    '## 三、各调仓期入选标的',
    ...result.periods.map((p) => `- **${p.period}**：${p.picks.join('、')}`),
    '',
    '---',
    '> 声明：以上为本地量化投研系统模型估算输出，仅供内部研究与演示，不构成投资建议。',
  ]
  return lines.join('\n')
}

export function exportBacktestReport(result: BacktestResult, format: 'md' | 'pdf'): void {
  const md = buildBacktestMarkdown(result)
  const safeName = `回测汇报-${result.config.moduleName.slice(0, 20)}-${result.config.endDate}`
  if (format === 'md') triggerDownload(`${safeName}.md`, md)
  else openPrintableReport(safeName, md)
}

export function buildStockResearchMarkdown(
  report: ResearchReport,
  narrative: string,
  evidenceSummaries: string[],
): string {
  const rating =
    report.overallScore >= 80
      ? '强烈推荐'
      : report.overallScore >= 60
        ? '推荐'
        : report.overallScore >= 40
          ? '中性偏谨慎'
          : '回避'
  const lines = [
    `# 个股深度投研报告 · ${report.stockName}（${report.stockCode}）`,
    '',
    `> 框架：${report.framework.institution} · ${report.framework.name} · 综合评分：**${report.overallScore}/100（${rating}）**`,
    '',
    ...(report.marketSnapshotLabel ? [`> ${report.marketSnapshotLabel}`, ''] : []),
    '## 一、多维度评分拆解',
    ...report.dimensions.map(
      (d) => `- **${d.name}**（权重 ${(d.weight * 100).toFixed(0)}%）：**${d.score} 分** — ${d.summary}`,
    ),
    '',
    '## 二、估值截面（同业对比）',
    `- PE(TTM)：${report.valuation.peCurrent?.toFixed(1) ?? '亏损'}（同业中位 ${report.valuation.peHistoricalMedian?.toFixed(1) ?? '—'}，同业分位 ${report.valuation.pePercentile ?? '—'}%）`,
    `- PB：${report.valuation.pbCurrent?.toFixed(2) ?? '—'}（同业中位 ${report.valuation.pbHistoricalMedian?.toFixed(2) ?? '—'}）`,
    '',
    '## 三、风险清单与潜在催化',
    ...report.risks.map((r) => `- **[${r.level}风险] ${r.category}**：${r.description}`),
    ...report.catalysts.map((c) => `- **潜在催化**：${c}`),
    '',
    '## 四、证据链摘要',
    ...evidenceSummaries.map((e) => `- ${e}`),
    '',
    '## 五、综合研报正文',
    narrative,
    '',
    '---',
    '> 声明：以上分析基于公开行情截面与模型规则引擎生成，不构成投资建议。',
  ]
  return lines.join('\n')
}

export function exportStockResearchReport(
  report: ResearchReport,
  narrative: string,
  evidenceSummaries: string[],
  format: 'md' | 'pdf',
): void {
  const md = buildStockResearchMarkdown(report, narrative, evidenceSummaries)
  const safeName = `个股研报-${report.stockName}-${report.stockCode}`
  if (format === 'md') triggerDownload(`${safeName}.md`, md)
  else openPrintableReport(safeName, md)
}

export function exportManagerBriefing(
  params: {
    regimeLabel: string
    regimeAdvice: string
    upRatio: number
    turnoverYi: number
    totalEquity: number
    totalPnl: number
    totalPnlPct: number
    liveCount: number
    simPortfolioCount: number
    riskAlerts: string[]
    proposals: ResearchProposal[]
  },
  format: 'md' | 'pdf',
): void {
  const today = new Date().toISOString().slice(0, 10)
  const statusZh: Record<string, string> = {
    pending: '待审批',
    approved: '已标记采纳',
    adopted: '已建模拟组合',
    rejected: '已退回补充',
  }
  const lines = [
    `# AlphaMind 投委会简报（${today}）`,
    '',
    `> 宏观体制：**${params.regimeLabel}** · 上涨占比 ${params.upRatio.toFixed(1)}% · 两市成交 ${Math.round(params.turnoverYi).toLocaleString('zh-CN')} 亿元`,
    '',
    '## 一、宏观温度与策略适配',
    `- ${params.regimeAdvice}`,
    '',
    '## 二、双账本资产与风控红灯',
    `- 合并总资产：**¥${Math.round(params.totalEquity).toLocaleString('zh-CN')}**`,
    `- 累计浮动盈亏：**${params.totalPnl >= 0 ? '+' : ''}¥${Math.round(params.totalPnl).toLocaleString('zh-CN')}（${params.totalPnlPct >= 0 ? '+' : ''}${params.totalPnlPct.toFixed(2)}%）**`,
    `- 实盘持仓：${params.liveCount} 只 · 模拟组合：${params.simPortfolioCount} 个`,
    ...(params.riskAlerts.length > 0
      ? params.riskAlerts.map((a) => `- **风控预警**：${a}`)
      : ['- 风控状态：当前未触发仓位超限、深度浮亏或卖出预警']),
    '',
    '## 三、团队投研提案进展',
    ...(params.proposals.length > 0
      ? params.proposals.map(
          (p) =>
            `- **${p.title}**（${statusZh[p.status] ?? p.status} · ${p.author}）：${p.summary}`,
        )
      : ['- 暂无研究员提交的投研提案']),
    '',
    '---',
    '> 声明：本简报由 AlphaMind 量化投研本地系统自动汇总，仅供内部投研复盘使用，不构成投资建议。',
  ]
  const md = lines.join('\n')
  const safeName = `投委会简报-${today}`
  if (format === 'md') triggerDownload(`${safeName}.md`, md)
  else openPrintableReport(safeName, md)
}
