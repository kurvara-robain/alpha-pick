#!/usr/bin/env node
// AlphaMind V3 本地全量自动化验收脚本 (R10: npm run verify:v3)
// 执行：1) Python V3 引擎验收测试 T01–T23  2) TS Vitest 全量测试  3) 生产构建 npm run build
// 输出机器可读报告 .runtime/v3/verify-v3-results.json；任一项失败返回非零退出码。
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT_DIR = path.join(ROOT, '.runtime', 'v3')
fs.mkdirSync(OUT_DIR, { recursive: true })

function findPython() {
  const candidates = [
    process.env.ALPHAMIND_PYTHON,
    path.join(ROOT, '.venv', 'bin', 'python'),
    'python3',
  ].filter(Boolean)
  for (const py of candidates) {
    const r = spawnSync(py, ['--version'], { encoding: 'utf8' })
    if (r.status === 0) return py
  }
  return null
}

function runStep(name, cmd, args) {
  const started = Date.now()
  console.log(`\n▶ [${name}] ${cmd} ${args.join(' ')}`)
  const res = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8' })
  const durationMs = Date.now() - started
  const passed = res.status === 0
  console.log(passed ? `✓ [${name}] PASS (${durationMs}ms)` : `✗ [${name}] FAIL (code=${res.status})`)
  if (!passed) {
    console.error(res.stdout?.slice(-1500))
    console.error(res.stderr?.slice(-1500))
  }
  return {
    name,
    command: `${cmd} ${args.join(' ')}`,
    passed,
    exitCode: res.status,
    durationMs,
    stdoutTail: (res.stdout || '').slice(-1200),
    stderrTail: (res.stderr || '').slice(-1200),
  }
}

const py = findPython()
if (!py) {
  console.error('[ERROR] 未找到可用的 Python 环境')
  process.exit(1)
}

const steps = [
  runStep('python-v3-acceptance-T01-T23', py, ['-m', 'unittest', '-v', 'scripts/test_v3_acceptance.py']),
  runStep('vitest-ts-suite', 'npx', ['vitest', 'run']),
  runStep('production-build', 'npm', ['run', 'build']),
]

const allPassed = steps.every((s) => s.passed)
const report = {
  schemaVersion: 'v3.0',
  verifiedAt: new Date().toISOString(),
  nodeVersion: process.version,
  pythonExecutable: py,
  allPassed,
  steps,
}

const reportPath = path.join(OUT_DIR, 'verify-v3-results.json')
fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8')
console.log(`\n验收报告已写入: ${path.relative(ROOT, reportPath)}`)
console.log(`总体结果: ${allPassed ? 'ALL PASS' : 'FAILED'}`)
process.exit(allPassed ? 0 : 1)
