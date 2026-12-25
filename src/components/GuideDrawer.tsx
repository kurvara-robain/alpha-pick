import { useEffect } from 'react'
import { useNavigate } from 'react-router'
import {
  ArrowRight,
  BookOpen,
  Compass,
  Gauge,
  HelpCircle,
  Search,
  Wrench,
  X,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { setActiveRole, type TeamRole } from '@/lib/teamStateStore'

const GLOSSARY: { term: string; plain: string; tip: string }[] = [
  {
    term: 'Run / configHash',
    plain: '一次锁定参数的选股实验及唯一指纹',
    tip: '像实验记录本：后面再改策略，历史 Run 结果也不会被冲乱',
  },
  {
    term: 'PIT 时间旅行',
    plain: '回到历史某一天，只用当天可得的数据',
    tip: '防止回测或复盘时偷看“未来答案”（防前视偏差）',
  },
  {
    term: 'IC20 / ICIR',
    plain: '因子预测未来 20 天涨跌的准度与稳定度',
    tip: '|IC| ≥ 0.04 较有效，|ICIR| ≥ 0.5 表示信号比较稳定',
  },
  {
    term: '夏普比率',
    plain: '每承担一份波动风险换来的收益性价比',
    tip: '> 1.0 较优，> 1.5 属于很不错的风险收益比',
  },
  {
    term: '最大回撤',
    plain: '历史上从最高点跌到最低点的最大跌幅',
    tip: '衡量最难熬时的亏钱体验，绝对值越小越抗跌',
  },
  {
    term: '知行 B1 / 缩量共振 / 坑口',
    plain: '实战向的 A 股右侧与低吸形态信号体系',
    tip: 'B1 偏低位黄金坑，缩量共振偏缩量粘合，坑口偏放量突破',
  },
]

export default function GuideDrawer({
  open,
  onClose,
}: {
  open: boolean
  onClose: () => void
}) {
  const navigate = useNavigate()

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  if (!open) return null

  const goRole = (role: TeamRole, path = '/') => {
    setActiveRole(role)
    navigate(path)
    onClose()
  }

  return (
    <>
      <div className="fixed inset-0 z-50 bg-black/30" onClick={onClose} />
      <aside
        aria-label="新手使用指南"
        className="fixed right-0 top-0 z-50 h-full w-full max-w-[520px] overflow-y-auto border-l border-gray-200 bg-white shadow-2xl"
      >
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-gray-100 bg-white px-5 py-3.5">
          <div className="flex items-center gap-2">
            <BookOpen className="h-4 w-4 text-amber-500" />
            <h2 className="text-sm font-bold text-gray-900">3 分钟上手指南</h2>
            <Badge variant="outline" className="border-amber-300 bg-amber-50 text-[10px] text-amber-700">
              新手必看
            </Badge>
          </div>
          <Button variant="ghost" size="sm" className="h-7 w-7 p-0" onClick={onClose} aria-label="关闭指南">
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="space-y-5 px-5 py-4 text-xs">
          {/* 1. 一句话心智模型 */}
          <section className="rounded-xl border border-amber-200 bg-amber-50/70 p-3.5">
            <div className="font-semibold text-amber-900">一句话看懂 AlphaMind</div>
            <p className="mt-1 leading-relaxed text-amber-800">
              这是一个小团队协同的量化投研流水线：<strong>研发造武器</strong>（数据、因子与算法），
              <strong>研究员挑股票写报告</strong>（选股、回测、证据链），
              <strong>管理者看大盘、批提案、盯盈亏</strong>。先在右上角选你的视角，再从上往下看即可。
            </p>
          </section>

          {/* 2. 三角色直达卡片 */}
          <section>
            <h3 className="mb-2.5 flex items-center gap-1.5 text-xs font-semibold text-gray-800">
              <Compass className="h-3.5 w-3.5 text-amber-500" />
              先选你的角色视角（点击直达）
            </h3>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {[
                {
                  role: 'developer' as const,
                  icon: Wrench,
                  title: '① 研发视角',
                  desc: '看数据健康与 PIT，将高 IC 因子从 Lab 发布上架',
                },
                {
                  role: 'researcher' as const,
                  icon: Search,
                  title: '② 研究视角',
                  desc: '一句话选股、回测、个股研报，一键提交提案',
                },
                {
                  role: 'manager' as const,
                  icon: Gauge,
                  title: '③ 管理视角',
                  desc: '看宏观三态、双账本盈亏与风控红灯，审批提案',
                },
              ].map((item) => (
                <button
                  key={item.role}
                  type="button"
                  onClick={() => goRole(item.role, '/')}
                  className="flex flex-col items-start rounded-lg border border-gray-200 bg-gray-50 p-3 text-left transition-colors hover:border-amber-300 hover:bg-amber-50/40"
                >
                  <div className="flex w-full items-center justify-between">
                    <item.icon className="h-3.5 w-3.5 text-amber-500" />
                    <ArrowRight className="h-3 w-3 text-gray-300" />
                  </div>
                  <div className="mt-1.5 font-semibold text-gray-900">{item.title}</div>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-gray-500">{item.desc}</p>
                </button>
              ))}
            </div>
          </section>

          {/* 3. 5 分钟完整体验动线 */}
          <section>
            <h3 className="mb-2.5 text-xs font-semibold text-gray-800">5 分钟体验闭环（照着点 4 步就全通）</h3>
            <div className="space-y-2">
              {[
                {
                  step: '1',
                  title: '一句话选股',
                  desc: '在研究视角首页点一个示例短句（如“找低估值高ROE的股票”），自动进入组合工作台生成候选。',
                  action: () => goRole('researcher', '/'),
                  btn: '去搜股',
                },
                {
                  step: '2',
                  title: '个股深挖 + 提报',
                  desc: '打开「个股投研」，搜一只股票生成评分与证据链，点击「提交投研提案」。',
                  action: () => goRole('researcher', '/research'),
                  btn: '去诊股',
                },
                {
                  step: '3',
                  title: '管理审批 + 一键建模拟组合',
                  desc: '切到「管理视角」，看宏观三态与风控红灯，对提案点「采纳并建模拟组合」或「仅标记采纳」。',
                  action: () => goRole('manager', '/'),
                  btn: '去驾驶舱',
                },
                {
                  step: '4',
                  title: '研发上架新因子',
                  desc: '切到「研发视角」，在因子注册表把实验中的因子点「发布上架」，研究员池即时同步。',
                  action: () => goRole('developer', '/'),
                  btn: '去实验室',
                },
              ].map((s) => (
                <div
                  key={s.step}
                  className="flex items-start justify-between gap-3 rounded-lg border border-gray-200 bg-white p-3"
                >
                  <div className="flex items-start gap-2.5">
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-amber-100 font-mono text-[11px] font-bold text-amber-700">
                      {s.step}
                    </span>
                    <div>
                      <div className="font-semibold text-gray-900">{s.title}</div>
                      <p className="mt-0.5 text-[11px] leading-relaxed text-gray-500">{s.desc}</p>
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={s.action}
                    className="h-6 shrink-0 border-amber-300 px-2 text-[11px] text-amber-700 hover:bg-amber-50"
                  >
                    {s.btn}
                  </Button>
                </div>
              ))}
            </div>
          </section>

          {/* 4. 专业词大白话字典 */}
          <section>
            <h3 className="mb-2.5 flex items-center gap-1.5 text-xs font-semibold text-gray-800">
              <HelpCircle className="h-3.5 w-3.5 text-amber-500" />
              专业术语大白话字典
            </h3>
            <div className="space-y-2">
              {GLOSSARY.map((g) => (
                <div key={g.term} className="rounded-lg border border-gray-100 bg-gray-50 px-3 py-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-semibold text-gray-900">{g.term}</span>
                    <span className="text-[11px] font-medium text-amber-700">{g.plain}</span>
                  </div>
                  <p className="mt-0.5 text-[11px] text-gray-500">{g.tip}</p>
                </div>
              ))}
            </div>
          </section>
        </div>
      </aside>
    </>
  )
}
