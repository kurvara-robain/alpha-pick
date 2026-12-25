import { useId } from 'react'
import { cn } from '@/lib/utils'

/**
 * 极简浅色机构风迷你走势图（Sparkline）
 * 对标 Robinhood Legend Market Movers 表格内嵌走势线，A股红涨绿跌。
 */
export function Sparkline({
  values,
  positive,
  width = 58,
  height = 20,
  className,
}: {
  values: number[]
  positive?: boolean
  width?: number
  height?: number
  className?: string
}) {
  const gradId = useId()
  if (!values || values.length < 2) return null

  const min = Math.min(...values)
  const max = Math.max(...values)
  const span = max - min || 1
  const padY = 2

  const points = values.map((v, i) => {
    const x = (i / (values.length - 1)) * width
    const y = height - padY - ((v - min) / span) * (height - padY * 2)
    return `${x.toFixed(1)},${y.toFixed(1)}`
  })

  const isUp = positive ?? values[values.length - 1] >= values[0]
  const stroke = isUp ? '#E11D48' : '#059669'
  const areaPoints = `0,${height} ${points.join(' ')} ${width},${height}`

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className={cn('inline-block shrink-0 overflow-visible', className)}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={stroke} stopOpacity="0.18" />
          <stop offset="100%" stopColor={stroke} stopOpacity="0.0" />
        </linearGradient>
      </defs>
      <polygon points={areaPoints} fill={`url(#${gradId})`} />
      <polyline
        fill="none"
        stroke={stroke}
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={points.join(' ')}
      />
    </svg>
  )
}

/**
 * 由个股多周期动量（mom60 / mom20 / ret5 / changePct）构造平滑 9 点迷你走势
 * 零额外网络请求，保持高频切换零卡顿。
 */
export function buildStockSparkline(s: {
  mom60: number
  mom20: number
  ret5: number
  changePct: number
}): number[] {
  const pEnd = 100
  const pPrev1 = pEnd / (1 + (s.changePct || 0) / 100)
  const p5 = pEnd / (1 + (s.ret5 || 0) / 100)
  const p20 = pEnd / (1 + (s.mom20 || 0) / 100)
  const p60 = pEnd / (1 + (s.mom60 || 0) / 100)
  const p40 = (p60 + p20) / 2
  const p12 = (p20 + p5) / 2
  const p3 = (p5 + pPrev1) / 2
  return [p60, p40, (p40 + p20) / 2, p20, p12, p5, p3, pPrev1, pEnd]
}

/**
 * 单元格深度占比背景条（Depth Bar）
 * 对标 Hyperliquid / Robinhood Legend，浅色半透明底条直观展示权重/得分/占比。
 */
export function DepthBarCell({
  ratio,
  tone = 'blue',
  children,
  className,
}: {
  /** 0 ~ 1 之间的填充比例 */
  ratio: number
  tone?: 'blue' | 'rose' | 'emerald' | 'amber' | 'slate'
  children: React.ReactNode
  className?: string
}) {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0))
  const bgMap: Record<typeof tone, string> = {
    blue: 'bg-[#175CD3]/10',
    rose: 'bg-rose-500/12',
    emerald: 'bg-emerald-500/12',
    amber: 'bg-amber-500/14',
    slate: 'bg-slate-400/15',
  }

  return (
    <div className={cn('relative overflow-hidden rounded-[4px] px-2 py-1', className)}>
      <div
        className={cn('pointer-events-none absolute inset-y-0 right-0 rounded-[4px] transition-all', bgMap[tone])}
        style={{ width: `${(clamped * 100).toFixed(1)}%` }}
      />
      <div className="relative z-10">{children}</div>
    </div>
  )
}

/**
 * 低饱和半透明状态胶囊（对标 Robinhood Legend Working / Filled / Canceled）
 */
export function SoftStatusPill({
  label,
  tone = 'slate',
  className,
}: {
  label: string
  tone?: 'blue' | 'emerald' | 'amber' | 'rose' | 'slate'
  className?: string
}) {
  const toneCls: Record<typeof tone, string> = {
    blue: 'border-blue-200/80 bg-blue-50/90 text-[#175CD3]',
    emerald: 'border-emerald-200/80 bg-emerald-50/90 text-emerald-700',
    amber: 'border-amber-200/80 bg-amber-50/90 text-amber-700',
    rose: 'border-rose-200/80 bg-rose-50/90 text-rose-700',
    slate: 'border-slate-200 bg-slate-50 text-slate-600',
  }

  return (
    <span
      className={cn(
        'inline-flex items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-[11.5px] font-medium',
        toneCls[tone],
        className,
      )}
    >
      {label}
    </span>
  )
}
