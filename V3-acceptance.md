# AlphaMind V3 本地验证版验收报告 (V3-acceptance)

- **验收日期**：2026-12-25
- **交付版本**：`v3-local-rc`
- **运行环境**：macOS (Apple Silicon) · Node `v22+` · Python `.venv/bin/python`
- **机器可读验收报告**：`.runtime/v3/verify-v3-results.json`

---

## 一、全量自动化验证总览 (`npm run verify:v3`)

| 验收套件 | 命令 | 结果 | 耗时 | 说明 |
| :--- | :--- | :---: | ---: | :--- |
| Python V3 核心引擎 (T01–T23) | `.venv/bin/python -m unittest -v scripts/test_v3_acceptance.py` | **PASS** | 258ms | 17 个独立测试方法全量覆盖 T01–T23 合成夹具 |
| 前端 Vitest 回归套件 | `npx vitest run` | **PASS** | 7,107ms | 8 个测试文件，110/110 项测试全部通过 |
| TypeScript & Vite 生产构建 | `npm run build` (`tsc -b && vite build`) | **PASS** | 12,945ms | 0 编译错误，生产包完整输出至 `dist/` |

---

## 二、R01–R11 整改项逐项核验

| 编号 | 整改主题 | 关键改动路径 | 状态 | 验证证据 |
| :--- | :--- | :--- | :---: | :--- |
| **R01** | 策略语义与输入校验 | `scripts/v3_engine.py`, `src/lib/api.ts` | **PASS** | T01–T04：支持 `<, <=, >, >=, =, 闭区间 between`；未知字段/非法算子/倒置区间/NaN/全空现金流均拒绝 |
| **R02** | 因子选择、排序与完整证据 | `scripts/v3_engine.py`, `src/lib/api.ts` | **PASS** | T05–T07：方向、百分位 `ceil(N*topPct/100)`、多因子交集、同分按代码升序稳定排序、仅因子可独立运行、参考因子与非法 `topPct` 拒绝、不截断原因证据 |
| **R03** | 历史数据与三类计算许可 | `scripts/v3_engine.py`, `scripts/backtest_runner.py`, `src/pages/BacktestPage.tsx` | **PASS** | T08–T10：公告可用时间 `availableDate <= D`、IPO 上市日过滤、未来数据修改不影响历史结果、缺失历史公告数据时严格 PIT 显式阻断并列出缺口 |
| **R04** | 成交时间、价格与资金账本 | `scripts/v3_engine.py` | **PASS** | T11–T13：次日开盘成交、先卖后买、100 股整手、禁透支；T11 零费 NAV=11,000.00、T12 滑点0.1%+佣金5 → 成交价60.06/现金3,989/NAV=10,989 精确一致；缺开盘价记未成交、缺收盘价沿用末次有效价并标 `staleValuationCodes`、末日信号记 `SIGNAL_AT_END_OF_RANGE` |
| **R05** | 资金参数贯通与指标统一 | `scripts/v3_engine.py`, `scripts/backtest_runner.py`, `vite-plugins/task-api.ts`, `src/pages/BacktestPage.tsx` | **PASS** | T14–T16：移除 100 万硬编码，10 万/50 万实参贯通；NAV `[100,120,90,110]` 精准产出 `+10%` 与 `-25%` 回撤；缺基准返回 `benchmarkAvailable=false`（不造假全 1 曲线）；零波动夏普返回 `null` 前端显示「不适用」 |
| **R06** | 输入冻结、归档与复现 | `scripts/v3_engine.py`, `vite-plugins/v3-api.ts`, `src/lib/api.ts`, `src/lib/experimentRun.ts` | **PASS** | T17–T19：`freeze_snapshot` + SHA-256 `manifest.json` 归档，篡改实时数据不影响复现，删除/损坏归档文件直接报 `SNAPSHOT_CORRUPTED`；`forkRunForComparison` 创建对照实验不改原冻结 Run |
| **R07** | API、任务错误与异常恢复 | `vite-plugins/v3-api.ts`, `scripts/v3_engine.py` | **PASS** | T20–T23：退出码=0 且产物真实存在/JSON合法/哈希匹配才允许 `completed`；非法配置退出非零不产出文件；服务重启自动标 `interrupted`；连续 3 次任务独立不串档 |
| **R08** | 跨页连续性与业务闭环 | `src/components/Layout.tsx`, `src/components/RunComparePanel.tsx`, `src/components/AIAssistantDrawer.tsx` | **PASS** | T24–T27：顶部「当前研究」任务条与顶栏菜单共享 `runId`；AI 助手未支持片段必须显式勾选确认后才允许创建 Run；实验对比对未筛选版本显示「待筛选」而非 `0%` 重叠 |
| **R09** | 本地保存、冲突合并与一键启动 | `src/lib/teamStateStore.ts`, `vite.config.ts`, `scripts/demo-v3.mjs` | **PASS** | T28–T30：`revision` 乐观锁 + `mergeTeamStates` 并发合并保留双方提案；`npm run demo:v3` 预检 Node/Python/数据/端口，不联网、不连券商 |
| **R10** | 自动化验收矩阵 | `scripts/verify-v3.mjs`, `scripts/test_v3_acceptance.py`, `src/__tests__/review-acceptance.test.ts` | **PASS** | 110 项 Vitest + T01–T23 Python 验收 + 生产构建全通过并留存 JSON 报告 |
| **R11** | 前端视觉与展示可用性 | `src/pages/HomePage.tsx`, `src/pages/ResearchPage.tsx`, `src/pages/BacktestPage.tsx`, `src/components/cockpit/ManagerCockpit.tsx`, `src/lib/reportExporter.ts` | **PASS** | T31–T33：13 个主路由全部 HTTP 200、0 白屏、0 报错；统一 `#101828/#F5F7FA/#175CD3` 视觉规范；补齐雷达图、回撤水面图、宏观广度与双账本条、MD/PDF 汇报导出；不雅命名已全量替换为「缩量共振」 |

---

## 三、数据边界声明
- 现有 `public/data/universe.json`（5,593 只，缺失 9 只）与 `kline/*.json` 可直接支撑**固定组合历史回放**与**本地交易模型仿真**；
- 真实全市场历史财报公告可用时间与历史退市成分尚未采购，严格 PIT 逐期重筛模式已通过独立合成 PIT 夹具（T08–T10）完整验证，在真实数据缺失时严格阻断并显式列出缺口，绝不伪造“研究级”输出。
- 验收完成后冻结 V3 本地验证版，等待项目负责人决定是否进入正式部署与大模型接入阶段。
