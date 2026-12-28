/** 相同权威 fixture + Hono 请求。计时与 SQL 诊断分离；不以返回行数推断 B-tree 页读取量。 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { performance } from 'node:perf_hooks'
import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import { Hono } from 'hono'
import { AppStore, searchRanges } from '@agent-workbench/core/storage/index'
import type { HistoryPage, Listing, Session } from '@agent-workbench/protocol/api'
import { mountChat } from '../apps/server/src/chat.ts'
import { historyFixture, seedHistory } from './history-fixture.ts'
import { startWebModel } from '../tests/fixtures/web-model.ts'

type Row = Record<string, unknown>
type Bindings = SQLInputValue[] | [Record<string, SQLInputValue>, ...SQLInputValue[]]
type Query = {
  executions: number
  rows: number
  rawMessageBytes: number
  rawMessageElements: number
  plans?: string[]
}
type Diagnostic = {
  statements: number
  deliveredRows: number
  rawMessageBytes: number
  rawMessageElements: number
  distinctRawMessageBytes: number
  distinctRawMessageElements: number
  projectedEntryRows: number
  projectedEntryBytes: number
  attachmentBytes: number
  lazyOutputBytes: number
  searchCandidates: number
  searchCandidateBytes: number
  queries: Record<string, Query>
}
function blank(): Diagnostic {
  return {
    statements: 0,
    deliveredRows: 0,
    rawMessageBytes: 0,
    rawMessageElements: 0,
    distinctRawMessageBytes: 0,
    distinctRawMessageElements: 0,
    projectedEntryRows: 0,
    projectedEntryBytes: 0,
    attachmentBytes: 0,
    lazyOutputBytes: 0,
    searchCandidates: 0,
    searchCandidateBytes: 0,
    queries: {},
  }
}
function instrument(db: DatabaseSync) {
  const prepare = db.prepare.bind(db)
  const originalExec = db.exec.bind(db)
  let current = blank()
  let seen = new Set<string>()
  let enabled = false
  let samples = new Map<string, Bindings>()
  function statement(sql: string, params: Bindings) {
    if (!enabled) return
    current.statements++
    if (!current.queries[sql])
      current.queries[sql] = { executions: 0, rows: 0, rawMessageBytes: 0, rawMessageElements: 0 }
    current.queries[sql].executions++
    if (!samples.has(sql)) samples.set(sql, params)
  }
  function row(sql: string, value: unknown) {
    if (!enabled || value === undefined || value === null || typeof value !== 'object') return
    const record = value as Row
    current.deliveredRows++
    if (typeof record.entry_json === 'string') {
      current.projectedEntryRows++
      current.projectedEntryBytes += Buffer.byteLength(record.entry_json)
    }
    if (typeof record.attachments_json === 'string')
      current.attachmentBytes += Buffer.byteLength(record.attachments_json)
    if (typeof record.output_json === 'string')
      current.lazyOutputBytes += Buffer.byteLength(record.output_json)
    const query = current.queries[sql]
    query.rows++
    for (const [key, field] of Object.entries(record)) {
      if (
        typeof field !== 'string' ||
        !['messages', 'message', 'message_json', 'value', 'raw_message'].includes(key)
      )
        continue
      let parsed: unknown
      try {
        parsed = JSON.parse(field)
      } catch {
        continue
      }
      const elements = Array.isArray(parsed) ? parsed : [parsed]
      // 只将具有原始 ModelMessage role/content 形态的 JSON 计入逻辑原始消息。
      if (!elements.every((e) => e && typeof e === 'object' && 'role' in e && 'content' in e))
        continue
      const bytes = Buffer.byteLength(field),
        count = elements.length
      current.rawMessageBytes += bytes
      current.rawMessageElements += count
      query.rawMessageBytes += bytes
      query.rawMessageElements += count
      const hash = createHash('sha256').update(field).digest('hex')
      if (!seen.has(hash)) {
        seen.add(hash)
        current.distinctRawMessageBytes += bytes
        current.distinctRawMessageElements += count
      }
    }
  }
  // 与生产 history_match 完全相同的字面 Unicode 匹配，仅诊断子进程复注册。
  // SQLite 自定义函数的实际调用次数是候选评估数，不是物理页访问数。
  db.function('history_match', { deterministic: true }, (text, query) => {
    if (enabled && typeof text === 'string') {
      current.searchCandidates++
      current.searchCandidateBytes += Buffer.byteLength(text)
    }
    return typeof text === 'string' && typeof query === 'string' && searchRanges(text, query).length
      ? 1
      : 0
  })
  Object.defineProperty(db, 'prepare', {
    configurable: true,
    value: (sql: string) => {
      const stmt = prepare(sql)
      return new Proxy(stmt, {
        get(target, key) {
          const fn = Reflect.get(target, key, target)
          if (typeof fn !== 'function') return fn
          if (key === 'all' || key === 'get' || key === 'run')
            return (...params: Bindings) => {
              statement(sql, params)
              const result = Reflect.apply(fn, target, params)
              if (key === 'all') (result as unknown[]).forEach((r) => row(sql, r))
              else if (key === 'get') row(sql, result)
              return result
            }
          if (key === 'iterate')
            return function* (...params: Bindings) {
              statement(sql, params)
              for (const result of Reflect.apply(fn, target, params) as Iterable<unknown>) {
                row(sql, result)
                yield result
              }
            }
          return fn.bind(target)
        },
      })
    },
  })
  Object.defineProperty(db, 'exec', {
    configurable: true,
    value: (sql: string) => {
      // exec 不返回查询行；正常读 API 不调用，多语句 exec 只计一次调用。
      statement('exec: ' + sql, [])
      return originalExec(sql)
    },
  })
  return {
    start() {
      current = blank()
      seen = new Set()
      samples = new Map()
      enabled = true
    },
    finish() {
      enabled = false
      for (const [sql, params] of samples) {
        if (!/^\s*(SELECT|WITH)\b/i.test(sql)) continue
        try {
          const stmt = prepare('EXPLAIN QUERY PLAN ' + sql)
          current.queries[sql].plans = (Reflect.apply(stmt.all, stmt, params) as Row[]).map((r) =>
            String(r.detail)
          )
        } catch {
          current.queries[sql].plans = ['unavailable']
        }
      }
      return current
    },
  }
}
function appFor(_store: AppStore) {
  const app = new Hono()
  app.onError((err, c) => c.json({ error: err.message }, 400))
  return app
}
const round = (n: number) => Math.round(n * 100) / 100
type ReadMetric = {
  wallMs: number
  cpuMs: number
  httpBodyBytes: number
  processMaxRssKiB: number
  sql?: Diagnostic
}
async function readChild(dbPath: string, id: string, query: string, diagnostic: boolean) {
  const store = new AppStore(dbPath),
    app = appFor(store)
  const instr = diagnostic ? instrument(store.db) : undefined
  const web = await mountChat(app, store)
  const base = '/api/sessions/' + id
  const metrics: Record<string, ReadMetric> = {}
  const rssBefore = process.resourceUsage().maxRSS
  async function get<T>(label: string, path: string) {
    instr?.start()
    const cpu = process.cpuUsage(),
      t = performance.now()
    const response = await app.request(path)
    const bytes = await response.arrayBuffer()
    const elapsed = performance.now() - t,
      used = process.cpuUsage(cpu)
    const sql = instr?.finish()
    if (!response.ok)
      throw Error(
        label + ' ' + response.status + ' ' + Buffer.from(bytes).toString('utf8').slice(0, 200)
      )
    metrics[label] = {
      wallMs: round(elapsed),
      cpuMs: round((used.user + used.system) / 1000),
      httpBodyBytes: bytes.byteLength,
      processMaxRssKiB: process.resourceUsage().maxRSS,
      ...(sql ? { sql } : {}),
    }
    // 浏览器 JSON 解析不计入服务端请求计时，与实际 HTTP body 分开。
    return JSON.parse(Buffer.from(bytes).toString('utf8')) as T
  }
  try {
    const first = await get<Session>('initial', base + '?view=page')
    if (!first.historyPage || first.history.length !== 50 || !first.historyPage.previous)
      throw Error('初始分页不符合 fixture')
    const earlier = await get<HistoryPage>(
      'older',
      base + '/history?before=' + first.historyPage.previous
    )
    if (!earlier.next) throw Error('前翻没有后续游标')
    await get<HistoryPage>('after', base + '/history?after=' + earlier.next)
    const listing = await get<Listing>(
      'searchListing',
      '/api/sessions?q=' + encodeURIComponent(query)
    )
    const locator = listing.sessions.find((s) => s.id === id)?.searchMatch?.message?.locator
    if (!locator) throw Error('未取得真实搜索定位')
    await get<HistoryPage>('locate', base + '/history?locate=' + locator)
    const byQuery = await get<HistoryPage>(
      'query',
      base + '/history?q=' + encodeURIComponent(query)
    )
    const output =
      byQuery.entries.find((entry) => entry.outputRef) ??
      earlier.entries.find((entry) => entry.outputRef) ??
      first.history.find((entry) => entry.outputRef)
    if (!output?.outputRef) throw Error('未取得真实懒加载工具结果')
    await get<{ output: unknown }>('output', base + '/history-output?ref=' + output.outputRef)
    await get('attachments', base + '/history-attachments')
    return { metrics, rssBeforeKiB: rssBefore, peakRssKiB: process.resourceUsage().maxRSS }
  } finally {
    await web.close()
  }
}
if (process.argv[2] === '--child') {
  const [, , , db, id, query, mode] = process.argv
  console.log(JSON.stringify(await readChild(db, id, query, mode === 'diagnostic')))
} else {
  const repeats = Number(process.env.AW_HISTORY_REPEAT || 3)
  const sizes = (process.env.AW_HISTORY_COUNTS || '100,1000,5000,10000').split(',').map(Number)
  const provider = await startWebModel()
  const data = await mkdtemp(join(tmpdir(), 'aw-sql-bench-'))
  const results = []
  try {
    for (const count of sizes) {
      const folder = await mkdtemp(join(data, 'size-'))
      const env = {
        ...process.env,
        AGENT_DATA_DIR: folder,
        AGENT_PROVIDER: 'compatible',
        AGENT_MODEL: 'history-fixture',
        AGENT_BASE_URL: provider.url,
        AGENT_API_KEY: 'MOCK_ONLY',
        AGENT_PROFILES_FILE: '',
        AGENT_WORKSPACES_FILE: '',
        AGENT_PROFILE: '',
        AGENT_WORKSPACE: '',
        AGENT_WORKSPACE_MODE: 'off',
        AGENT_PERMISSIONS: '',
        AGENT_WORKSPACE_COMMANDS: '',
        AGENT_TRUST_WORKSPACE_COMMANDS: '',
        AGENT_SKILLS_DIR: '',
        AGENT_MCP_CONFIG: '',
        AGENT_MCP_INSTALL_FILE: '',
        AGENT_SKILLS_INSTALL_FILE: '',
        AGENT_EXTENSIONS: '',
        AGENT_TRUST_LOCAL_EXTENSIONS: '',
        AGENT_SEARCH_PROVIDER: 'none',
        AGENT_PRESET: 'general',
        AGENT_CONTEXT_WINDOW: '128000',
      }
      const old = process.env
      process.env = env
      const db = join(folder, 'workbench.sqlite')
      const store = new AppStore(db),
        app = appFor(store)
      const web = await mountChat(app, store)
      const fixture = await historyFixture(count)
      let id: string, write: ReturnType<typeof seedHistory>
      try {
        const res = await app.request('/api/sessions?view=page', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        })
        if (!res.ok) throw Error(await res.text())
        id = ((await res.json()) as Session).id
        write = seedHistory(store, id, fixture)
      } finally {
        await web.close()
        process.env = old
      }
      const samples = []
      for (let rep = 0; rep < repeats; rep++) {
        const run = (mode: string) =>
          JSON.parse(
            execFileSync(
              process.execPath,
              [fileURLToPath(import.meta.url), '--child', db, id, fixture.query, mode],
              {
                env,
                encoding: 'utf8',
                maxBuffer: 32 * 1024 * 1024,
                timeout: 120000,
                stdio: ['ignore', 'pipe', 'inherit'],
              }
            )
          ) as Awaited<ReturnType<typeof readChild>>
        const timed = run('timed'),
          diagnostics = run('diagnostic')
        for (const [label, item] of Object.entries(timed.metrics)) {
          if (item.httpBodyBytes !== diagnostics.metrics[label].httpBodyBytes)
            throw Error('诊断请求响应长度变化 ' + label)
          // 只保留未经诊断扰动的时间、CPU、内存；SQL 计数来自独立请求过程。
          item.sql = diagnostics.metrics[label].sql
        }
        samples.push(timed)
        console.error(
          'SQL benchmark',
          count,
          'rep',
          rep + 1,
          JSON.stringify(
            Object.fromEntries(
              Object.entries(timed.metrics).map(([k, v]) => [
                k,
                { ms: v.wallMs, rows: v.sql?.deliveredRows, raw: v.sql?.rawMessageElements },
              ])
            )
          )
        )
      }
      results.push({ count, write, samples })
    }
    const report = {
      node: process.version,
      architecture: process.arch,
      platform: process.platform,
      repeats,
      description:
        'Wall+CPU measured with Hono app.request and full response bytes, not JSON client parse or network overhead. Fresh child per size/repetition; maxRSS is whole process high-water including mountChat, cumulative across 8 reads. SQL diagnostics separate identical request sequence; delivered rows not physical B-tree pages. Diagnostic-only history_match uses exact same searchRanges, counts actual SQL scalar candidate evaluations (not physical rows/pages); projected entry, attachment and output delivered bytes separate.',
      results,
    }
    if (process.env.AW_HISTORY_SQL_OUTPUT)
      await writeFile(process.env.AW_HISTORY_SQL_OUTPUT, JSON.stringify(report, null, 2) + '\n')
    console.log(JSON.stringify(report))
  } finally {
    await provider.close()
    await rm(data, { recursive: true, force: true })
  }
}
