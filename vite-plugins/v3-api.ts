// ─────────────────────────────────────────────────────────────
// AlphaMind V3 本地权威 API 中间件 (R00 / R06 / R07 / R09)
// 目录：.runtime/v3/{snapshots,runs,tasks,artifacts}
// - 严格输入校验（非法返回 400/422）
// - 快照冻结（复制文件 + SHA-256 清单）与完整性校验复现
// - 原子落盘任务日志与产物；仅当退出码=0 且产物存在、JSON合法、哈希一致才标 completed
// - 服务重启自动将未完成残留任务标记为 interrupted 并允许重试
// ─────────────────────────────────────────────────────────────
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import type { Plugin, ViteDevServer } from 'vite'
import { resolvePythonExecutable } from './python-runtime'
import { PROJECT_ROOT, projectPath } from './runtime'

const VENV_PY = projectPath('.venv', 'bin', 'python')
const PYTHON_EXECUTABLE = fs.existsSync(VENV_PY) ? VENV_PY : resolvePythonExecutable()
const PYTHON_ENV = { ...process.env, PYTHONUTF8: '1' }

const V3_ROOT = projectPath('.runtime', 'v3')
const SNAPSHOTS_DIR = path.join(V3_ROOT, 'snapshots')
const RUNS_DIR = path.join(V3_ROOT, 'runs')
const TASKS_DIR = path.join(V3_ROOT, 'tasks')
const ARTIFACTS_DIR = path.join(V3_ROOT, 'artifacts')
const PUBLIC_DATA_DIR = projectPath('public', 'data')

interface V3TaskLog {
  taskId: string
  runId: string
  attemptId: string
  startedAt: string
  completedAt?: string
  status: 'pending' | 'running' | 'completed' | 'failed' | 'interrupted'
  progress: number
  configHash: string
  snapshotId: string
  configPath: string
  exitCode?: number | null
  artifactPath?: string
  artifactVerified?: boolean
  errorCode?: string
  error?: string
}

function ensureDirs(): void {
  for (const d of [SNAPSHOTS_DIR, RUNS_DIR, TASKS_DIR, ARTIFACTS_DIR]) {
    fs.mkdirSync(d, { recursive: true })
  }
}

function atomicWriteJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmp = `${filePath}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8')
  fs.renameSync(tmp, filePath)
}

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex')
}

function sha256Json(obj: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(obj)).digest('hex')
}

function uid(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

function json(res: import('node:http').ServerResponse, status: number, body: unknown): void {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(body))
}

function readBody(req: import('node:http').IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
  })
}

function markStaleTasksInterrupted(): void {
  ensureDirs()
  for (const name of fs.readdirSync(TASKS_DIR)) {
    if (!name.endsWith('.json')) continue
    const fp = path.join(TASKS_DIR, name)
    try {
      const task = JSON.parse(fs.readFileSync(fp, 'utf8')) as V3TaskLog
      if (task.status === 'pending' || task.status === 'running') {
        task.status = 'interrupted'
        task.completedAt = new Date().toISOString()
        task.errorCode = 'SERVER_RESTARTED'
        task.error = '本地服务重启导致任务中断，可重新发起执行'
        atomicWriteJson(fp, task)
      }
    } catch {
      /* ignore corrupted log */
    }
  }
}

function freezeSnapshotFiles(codes: string[], metadata: Record<string, unknown>, snapshotId = uid('snap')): { snapshotId: string; dir: string; manifest: Record<string, unknown> } {
  ensureDirs()
  const dir = path.join(SNAPSHOTS_DIR, snapshotId)
  fs.mkdirSync(dir, { recursive: true })

  const relFiles = ['universe.json', 'indices.json', 'meta.json']
  for (const c of codes) {
    const rel = path.join('kline', `${c}.json`)
    if (fs.existsSync(path.join(PUBLIC_DATA_DIR, rel))) {
      relFiles.push(rel)
    }
  }

  const manifestFiles: Record<string, { sha256: string; size: number }> = {}
  for (const rel of relFiles) {
    const src = path.join(PUBLIC_DATA_DIR, rel)
    if (!fs.existsSync(src)) continue
    const dst = path.join(dir, rel)
    fs.mkdirSync(path.dirname(dst), { recursive: true })
    fs.copyFileSync(src, dst)
    manifestFiles[rel.replace(/\\/g, '/')] = {
      sha256: sha256File(dst),
      size: fs.statSync(dst).size,
    }
  }

  const manifest = {
    schemaVersion: 'v3.0',
    snapshotId,
    createdAt: new Date().toISOString(),
    metadata,
    files: manifestFiles,
  }
  atomicWriteJson(path.join(dir, 'manifest.json'), manifest)
  return { snapshotId, dir, manifest }
}

function validateExecutePayload(body: Record<string, unknown>): string | null {
  const action = body.action ?? 'backtest'
  if (action !== 'backtest' && action !== 'screen') return 'action 必须为 backtest 或 screen'
  if (action === 'backtest') {
    const cap = Number(body.capital)
    if (!Number.isFinite(cap) || cap <= 0) return '初始资金 capital 必须为有限正数'
    const topN = Number(body.topN ?? 25)
    if (!Number.isInteger(topN) || topN < 1) return 'topN 必须为正整数'
    const startDate = String(body.startDate ?? '')
    const endDate = String(body.endDate ?? '')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
      return 'startDate 和 endDate 必须为 YYYY-MM-DD'
    }
    if (startDate > endDate) return 'startDate 不能晚于 endDate'
    const rebalance = String(body.rebalance ?? 'monthly')
    if (!['daily', 'weekly', 'monthly'].includes(rebalance)) return `不支持的调仓频率: ${rebalance}`
  }
  return null
}

export function v3Api(): Plugin {
  markStaleTasksInterrupted()

  const installMiddleware = (server: { middlewares: ViteDevServer['middlewares'] }) => {
    server.middlewares.use(async (req, res, next) => {
      const url = req.url?.split('?')[0] ?? ''
      if (!url.startsWith('/api/v3/')) return next()

      ensureDirs()

      // Fixed basket replay must use the same market files whenever a Run is recalculated.
      if (url === '/api/v3/replay-inputs' && req.method === 'POST') {
        try {
          const { runId, codes } = JSON.parse(await readBody(req)) as { runId?: string; codes?: string[] }
          if (typeof runId !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(runId) ||
              !Array.isArray(codes) || !codes.length || codes.length > 25 ||
              codes.some((code) => typeof code !== 'string' || !/^\d{6}\.(SH|SZ|BJ)$/.test(code))) {
            json(res, 422, { error: '回放需要有效的 Run 与 1–25 个证券代码' })
            return
          }

          const snapshotId = `replay-${runId}`
          const dir = path.join(SNAPSHOTS_DIR, snapshotId)
          const manifestPath = path.join(dir, 'manifest.json')
          const required = ['indices.json', 'meta.json', ...codes.map((code) => `kline/${code}.json`)]

          if (!fs.existsSync(dir)) {
            const missing = required.filter((rel) => !fs.existsSync(path.join(PUBLIC_DATA_DIR, rel)))
            if (missing.length) throw new Error(`缺少回放行情：${missing.join('、')}`)
            const stagingId = uid('replay-staging')
            const stagingDir = path.join(SNAPSHOTS_DIR, stagingId)
            try {
              const frozen = freezeSnapshotFiles(codes, { runId, codes }, stagingId)
              atomicWriteJson(path.join(stagingDir, 'manifest.json'), { ...frozen.manifest, snapshotId })
              fs.renameSync(stagingDir, dir)
            } finally {
              fs.rmSync(stagingDir, { recursive: true, force: true })
            }
          }

          const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
            snapshotId: string
            metadata: { runId: string; codes: string[] }
            files: Record<string, { sha256: string }>
          }
          if (manifest.snapshotId !== snapshotId || manifest.metadata.runId !== runId ||
              JSON.stringify(manifest.metadata.codes) !== JSON.stringify(codes)) {
            throw new Error('冻结行情与当前 Run 候选不一致，请创建新 Run')
          }

          const [indices, meta, ...klines] = required.map((rel) => {
            const data = fs.readFileSync(path.join(dir, rel))
            if (crypto.createHash('sha256').update(data).digest('hex') !== manifest.files[rel]?.sha256) {
              throw new Error(`冻结行情校验失败：${rel}`)
            }
            return JSON.parse(data.toString('utf8')) as unknown
          })
          json(res, 200, { snapshotId, indices, meta, klines })
        } catch (e) {
          json(res, 409, { error: e instanceof Error ? e.message : '无法读取冻结回放行情' })
        }
        return
      }

      // ── POST /api/v3/snapshots/freeze ──
      if (url === '/api/v3/snapshots/freeze' && req.method === 'POST') {
        try {
          const raw = await readBody(req)
          const body = (raw ? JSON.parse(raw) : {}) as { codes?: string[]; metadata?: Record<string, unknown> }
          const snap = freezeSnapshotFiles(Array.isArray(body.codes) ? body.codes : [], body.metadata ?? {})
          json(res, 200, { ok: true, snapshotId: snap.snapshotId, manifest: snap.manifest })
        } catch (e) {
          json(res, 400, { ok: false, errorCode: 'SNAPSHOT_ERROR', error: String(e) })
        }
        return
      }

      // ── POST /api/v3/runs/execute ──
      if (url === '/api/v3/runs/execute' && req.method === 'POST') {
        let body: Record<string, unknown>
        try {
          body = JSON.parse(await readBody(req)) as Record<string, unknown>
        } catch {
          json(res, 400, { ok: false, errorCode: 'INVALID_JSON', error: '请求体不是有效 JSON' })
          return
        }

        const validationErr = validateExecutePayload(body)
        if (validationErr) {
          json(res, 422, { ok: false, errorCode: 'VALIDATION_ERROR', error: validationErr })
          return
        }

        const taskId = uid('v3task')
        const runId = typeof body.runId === 'string' && body.runId ? body.runId : uid('v3run')
        const attemptId = uid('att')
        const codes = Array.isArray(body.codes) ? (body.codes as string[]) : []

        let snapshotId = typeof body.snapshotId === 'string' && body.snapshotId ? body.snapshotId : ''
        let dataDir = PUBLIC_DATA_DIR
        let verifyFlag = false

        if (snapshotId) {
          dataDir = path.join(SNAPSHOTS_DIR, snapshotId)
          verifyFlag = true
        } else if (body.freezeSnapshot !== false) {
          const frozen = freezeSnapshotFiles(codes, { runId, taskId })
          snapshotId = frozen.snapshotId
          dataDir = frozen.dir
          verifyFlag = true
        }

        const configPayload = {
          ...body,
          schemaVersion: 'v3.0',
          taskId,
          runId,
          attemptId,
          snapshotId,
        }
        const configHash = sha256Json(configPayload)
        const configPath = path.join(RUNS_DIR, `${taskId}.config.json`)
        const artifactPath = path.join(ARTIFACTS_DIR, `${taskId}.result.json`)
        atomicWriteJson(configPath, { ...configPayload, configHash })

        const taskLog: V3TaskLog = {
          taskId,
          runId,
          attemptId,
          startedAt: new Date().toISOString(),
          status: 'running',
          progress: 10,
          configHash,
          snapshotId,
          configPath: path.relative(PROJECT_ROOT, configPath),
        }
        const taskLogPath = path.join(TASKS_DIR, `${taskId}.json`)
        atomicWriteJson(taskLogPath, taskLog)

        const scriptArgs = [
          projectPath('scripts', 'v3_engine.py'),
          '--config-file', configPath,
          '--output-file', artifactPath,
          '--data-dir', dataDir,
        ]
        if (verifyFlag) scriptArgs.push('--verify-snapshot')

        const child = spawn(PYTHON_EXECUTABLE, scriptArgs, {
          cwd: PROJECT_ROOT,
          env: PYTHON_ENV,
          timeout: 300000,
        })

        let stderr = ''
        child.stderr?.on('data', (d: Buffer) => { stderr += d.toString() })

        child.on('close', (code) => {
          taskLog.exitCode = code
          taskLog.completedAt = new Date().toISOString()

          // R07: 仅当退出码=0 且产物真实存在、JSON合法且 taskId/configHash 一致，才允许标 completed
          if (code === 0 && fs.existsSync(artifactPath)) {
            try {
              const parsed = JSON.parse(fs.readFileSync(artifactPath, 'utf8')) as Record<string, unknown>
              if (parsed.taskId === taskId && parsed.configHash === configHash) {
                taskLog.status = 'completed'
                taskLog.progress = 100
                taskLog.artifactPath = path.relative(PROJECT_ROOT, artifactPath)
                taskLog.artifactVerified = true
                atomicWriteJson(taskLogPath, taskLog)
                return
              }
              taskLog.status = 'failed'
              taskLog.errorCode = 'ARTIFACT_MISMATCH'
              taskLog.error = '产物校验失败：taskId 或 configHash 不一致'
            } catch {
              taskLog.status = 'failed'
              taskLog.errorCode = 'ARTIFACT_CORRUPTED'
              taskLog.error = '产物 JSON 解析失败'
            }
          } else {
            taskLog.status = 'failed'
            try {
              const errObj = JSON.parse(stderr.trim().split('\n').pop() || '{}') as { errorCode?: string; error?: string }
              taskLog.errorCode = errObj.errorCode ?? (code === 0 ? 'MISSING_ARTIFACT' : 'ENGINE_FAILED')
              taskLog.error = errObj.error ?? (code === 0 ? '引擎退出码为 0 但未生成产物文件' : `引擎退出码 ${code}`)
            } catch {
              taskLog.errorCode = code === 0 ? 'MISSING_ARTIFACT' : 'ENGINE_FAILED'
              taskLog.error = stderr.slice(0, 300) || `引擎退出码 ${code}`
            }
          }
          atomicWriteJson(taskLogPath, taskLog)
        })

        child.on('error', (err) => {
          taskLog.status = 'failed'
          taskLog.completedAt = new Date().toISOString()
          taskLog.errorCode = 'SPAWN_ERROR'
          taskLog.error = err.message
          atomicWriteJson(taskLogPath, taskLog)
        })

        json(res, 202, { ok: true, taskId, runId, attemptId, snapshotId, configHash, status: 'running' })
        return
      }

      // ── GET /api/v3/tasks ──
      if (url === '/api/v3/tasks' && req.method === 'GET') {
        const list: V3TaskLog[] = []
        for (const name of fs.readdirSync(TASKS_DIR)) {
          if (!name.endsWith('.json')) continue
          try {
            list.push(JSON.parse(fs.readFileSync(path.join(TASKS_DIR, name), 'utf8')) as V3TaskLog)
          } catch { /* skip */ }
        }
        list.sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1))
        json(res, 200, list)
        return
      }

      // ── GET /api/v3/tasks/:id ──
      const taskMatch = url.match(/^\/api\/v3\/tasks\/([^/]+)$/)
      if (taskMatch && req.method === 'GET') {
        const fp = path.join(TASKS_DIR, `${taskMatch[1]}.json`)
        if (!fs.existsSync(fp)) {
          json(res, 404, { ok: false, errorCode: 'TASK_NOT_FOUND', error: '任务不存在' })
          return
        }
        json(res, 200, JSON.parse(fs.readFileSync(fp, 'utf8')))
        return
      }

      // ── GET /api/v3/artifacts/:id ──
      const artMatch = url.match(/^\/api\/v3\/artifacts\/([^/]+)$/)
      if (artMatch && req.method === 'GET') {
        const fp = path.join(ARTIFACTS_DIR, `${artMatch[1]}.result.json`)
        if (!fs.existsSync(fp)) {
          json(res, 404, { ok: false, errorCode: 'ARTIFACT_NOT_FOUND', error: '产物不存在' })
          return
        }
        res.statusCode = 200
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        res.end(fs.readFileSync(fp, 'utf8'))
        return
      }

      next()
    })
  }

  return {
    name: 'alphamind-v3-api',
    configureServer: installMiddleware,
    configurePreviewServer: installMiddleware,
  }
}
