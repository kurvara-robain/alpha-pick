// 机构级量化终端语义色：涨/正常 #10B981，跌/告警 #F43F5E，使用 Unicode 减号 U+2212
export function pctColor(pct: number): string {
  if (pct > 0) return 'text-[#10B981]'
  if (pct < 0) return 'text-[#F43F5E]'
  return 'text-[#71717A]'
}

export function pctBg(pct: number): string {
  if (pct > 0) return 'bg-[#10B981]/10 text-[#10B981] border-[#10B981]/25'
  if (pct < 0) return 'bg-[#F43F5E]/10 text-[#F43F5E] border-[#F43F5E]/25'
  return 'bg-white/5 text-[#71717A] border-white/10'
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

/** 拆分为整数部分与小数部分，供高亮整数、弱化小数展示 */
export function splitNumParts(n: number, digits = 2): { intPart: string; decPart: string } {
  const formatted = fmtNum(n, digits)
  const dotIdx = formatted.indexOf('.')
  if (dotIdx < 0) return { intPart: formatted, decPart: '' }
  return {
    intPart: formatted.slice(0, dotIdx),
    decPart: formatted.slice(dotIdx),
  }
}
