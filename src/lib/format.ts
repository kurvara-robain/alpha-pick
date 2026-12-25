// A 股浅色终端语义色：红涨绿跌，高对比度 + Unicode 减号 U+2212
export function pctColor(pct: number): string {
  if (pct > 0) return 'text-rose-600'
  if (pct < 0) return 'text-emerald-600'
  return 'text-gray-500'
}

export function pctBg(pct: number): string {
  if (pct > 0) return 'bg-rose-50 text-rose-600 border-rose-200'
  if (pct < 0) return 'bg-emerald-50 text-emerald-600 border-emerald-200'
  return 'bg-gray-50 text-gray-500 border-gray-200'
}

export function fmtPct(pct: number): string {
  const abs = Math.abs(pct).toFixed(2)
  if (pct > 0) return `+${abs}%`
  if (pct < 0) return `\u2212${abs}%`
  return `0.00%`
}

export function fmtNum(n: number, digits = 2): string {
  const sign = n < 0 ? '\u2212' : ''
  const abs = Math.abs(n).toLocaleString('zh-CN', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })
  return `${sign}${abs}`
}

export function splitNumParts(n: number, digits = 2): { intPart: string; decPart: string } {
  const formatted = fmtNum(n, digits)
  const dotIdx = formatted.indexOf('.')
  if (dotIdx < 0) return { intPart: formatted, decPart: '' }
  return {
    intPart: formatted.slice(0, dotIdx),
    decPart: formatted.slice(dotIdx),
  }
}
