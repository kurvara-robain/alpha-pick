#!/usr/bin/env node
// AlphaMind V3 本地一键演示启动脚本 (R09: npm run demo:v3)
// 启动前检查 Node、Python、本地数据目录与 7200 端口，不自动联网刷新或连券商。
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PORT = 7200

function checkPort(port) {
  return new Promise((resolve) => {
    const server = net.createServer()
    server.once('error', () => resolve(false))
    server.once('listening', () => {
      server.close(() => resolve(true))
    })
    server.listen(port, '127.0.0.1')
  })
}

function findPython() {
  const candidates = [
    process.env.ALPHAMIND_PYTHON,
    path.join(ROOT, '.venv', 'bin', 'python'),
    'python3',
  ].filter(Boolean)
  for (const py of candidates) {
    const r = spawnSync(py, ['--version'], { encoding: 'utf8' })
    if (r.status === 0) return { bin: py, version: (r.stdout || r.stderr).trim() }
  }
  return null
}

async function main() {
  console.log('=== AlphaMind V3 本地演示环境检查 ===')
  console.log(`Node: ${process.version}`)

  const py = findPython()
  if (!py) {
    console.error('[ERROR] 未找到可用的 Python 环境（请设置 ALPHAMIND_PYTHON 或安装 .venv）')
    process.exit(1)
  }
  console.log(`Python: ${py.version} (${py.bin})`)

  const requiredFiles = [
    'public/data/universe.json',
    'public/data/indices.json',
    'public/data/meta.json',
    'scripts/v3_engine.py',
  ]
  for (const rel of requiredFiles) {
    if (!fs.existsSync(path.join(ROOT, rel))) {
      console.error(`[ERROR] 缺少本地必需文件: ${rel}`)
      process.exit(1)
    }
  }
  console.log('本地数据与 V3 引擎文件: 齐全')

  for (const dir of ['.runtime/v3/snapshots', '.runtime/v3/runs', '.runtime/v3/tasks', '.runtime/v3/artifacts']) {
    fs.mkdirSync(path.join(ROOT, dir), { recursive: true })
  }

  const free = await checkPort(PORT)
  if (!free) {
    console.log(`[INFO] 端口 ${PORT} 已在运行服务，可直接访问 http://localhost:${PORT}/`)
    process.exit(0)
  }

  console.log(`启动本地 Vite 服务: http://localhost:${PORT}/ ...`)
  const child = spawn('npx', ['vite', '--host', '127.0.0.1', '--port', String(PORT)], {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, ALPHAMIND_PYTHON: py.bin },
  })
  child.on('exit', (code) => process.exit(code ?? 0))
}

main()
