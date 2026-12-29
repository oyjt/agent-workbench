import { expect, it } from 'vitest'
import { Hono } from 'hono'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { ModelMessage } from 'ai'
import type { Entry, HistoryPage, Listing, Session } from '@agent-workbench/protocol/api'
import { AppStore } from '@agent-workbench/core/storage/index'
import { prepareUserContent } from '@agent-workbench/core/agent/attachments'
import { mountChat } from '../apps/server/src/chat.ts'
import { associateSources, visibleHistory } from '@agent-workbench/core/storage/history-projection'
import { startWebModel } from './fixtures/web-model.ts'

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'aw-history-semantic-'))
  const provider = await startWebModel()
  const previous = process.env
  process.env = {
    ...previous,
    AGENT_DATA_DIR: dir,
    AGENT_PROVIDER: 'compatible',
    AGENT_MODEL: 'fixture',
    AGENT_BASE_URL: provider.url,
    AGENT_API_KEY: 'MOCK_ONLY',
    AGENT_PROFILES_FILE: '',
    AGENT_WORKSPACES_FILE: '',
    AGENT_WORKSPACE: '',
    AGENT_WORKSPACE_MODE: 'off',
    AGENT_PERMISSIONS: '',
    AGENT_WORKSPACE_COMMANDS: '',
    AGENT_TRUST_WORKSPACE_COMMANDS: '',
    AGENT_SKILLS_DIR: '',
    AGENT_MCP_CONFIG: '',
    AGENT_SEARCH_PROVIDER: 'none',
    AGENT_EXTENSIONS: '',
    AGENT_MCP_INSTALL_FILE: '',
    AGENT_SKILLS_INSTALL_FILE: '',
  }
  const store = new AppStore(),
    app = new Hono()
  app.onError((error, c) => c.json({ error: error.message }, 400))
  const web = await mountChat(app, store)
  const request = (url: string, body?: unknown) =>
    app.request(
      url,
      body === undefined
        ? {}
        : {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          }
    )
  async function get<T>(url: string, body?: unknown) {
    const response = await request(url, body)
    if (!response.ok) throw Error(response.status + ' ' + (await response.text()))
    return (await response.json()) as T
  }
  const make = () => get<Session>('/api/sessions?view=page', {})
  return {
    store,
    request,
    get,
    make,
    close: async () => {
      await web.close()
      process.env = previous
      await provider.close()
      await rm(dir, { recursive: true, force: true })
    },
  }
}
type Fixture = Awaited<ReturnType<typeof setup>>
async function allPages(f: Fixture, id: string) {
  const url = '/api/sessions/' + id
  const first = await f.get<Session>(url + '?view=page')
  let page: HistoryPage = { ...first.historyPage!, entries: first.history }
  const parts = [page]
  while (page.previous) {
    const older = await f.get<HistoryPage>(url + '/history?before=' + page.previous)
    expect(older.end).toBe(page.start)
    expect(older.entries.length).toBeLessThanOrEqual(50)
    parts.unshift(older)
    page = older
  }
  const rows: Entry[] = []
  for (const item of parts) {
    for (const row of item.entries) {
      if (row.outputRef) {
        const result = await f.get<{ output: unknown }>(
          url + '/history-output?ref=' + row.outputRef
        )
        const { outputRef: _, outputBytes: __, ...rest } = row
        rows.push({ ...rest, output: result.output })
      } else rows.push(row)
    }
  }
  expect(rows).toHaveLength(first.historyPage!.total)
  return { rows, first, parts }
}
const source = { url: 'https://example.com/article', title: '真实来源', snippet: '来源摘要' }
const large = { type: 'text' as const, value: '大工具输出'.repeat(5000) }

it('SQL 分页与旧完整投影等价：跨页工具合并、真实来源/推理、附件、Unicode 搜索和分支', async () => {
  const f = await setup()
  try {
    const session = await f.make(),
      other = await f.make()
    const id = session.id,
      url = '/api/sessions/' + id
    const rawUser = await prepareUserContent(
      '唯一附件查询 Σ😀',
      [{ name: 'real.txt', data: Buffer.from('attachment private marker').toString('base64') }],
      true
    )
    const run = f.store.start(
      id,
      rawUser,
      {
        hash: 'fixture-context',
        message: { role: 'user', content: '[Workbench 当前运行上下文数据] internal-only-marker' },
      },
      'on'
    )
    const prefix: ModelMessage[] = [
      ...run.messages,
      {
        role: 'assistant',
        content: [
          { type: 'reasoning', text: '实际推理文本' },
          { type: 'text', text: '引用来源的回复' },
        ],
      },
      {
        role: 'assistant',
        content: [
          {
            type: 'tool-call',
            toolCallId: 'read-1',
            toolName: 'read_file',
            input: { path: 'safe.txt' },
          },
        ],
      },
      {
        role: 'tool',
        content: [
          { type: 'tool-result', toolCallId: 'read-1', toolName: 'read_file', output: large },
        ],
      },
      { role: 'assistant', content: '读取成功' },
      { role: 'user', content: '原始写入历史' },
      {
        role: 'assistant',
        content: [
          {
            type: 'tool-call',
            toolCallId: 'write-1',
            toolName: 'create_file',
            input: { path: '.env', text: 'PRIVATE_WRITE_PAYLOAD' },
          },
          { type: 'tool-approval-request', approvalId: 'approval-1', toolCallId: 'write-1' },
        ],
      },
      {
        role: 'tool',
        content: [{ type: 'tool-approval-response', approvalId: 'approval-1', approved: false }],
      },
      {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: 'write-1',
            toolName: 'create_file',
            output: { type: 'execution-denied', reason: '拒绝' },
          },
        ],
      },
      { role: 'assistant', content: '写入被拒绝' },
      ...Array.from({ length: 120 }, (_, index): ModelMessage => ({
        role: index % 2 ? 'assistant' : 'user',
        content: '历史填充 ' + index,
      })),
    ]
    // 来源事件的 Run 边界不能跨下一条用户问题，使用实际完成的一轮。
    const first = prefix.slice(0, 6)
    f.store.recordReasoningTiming(run.id, 0, 123, '实际推理文本')
    f.store.recordWebSource(run.id, source)
    f.store.recordWebCitation(run.id, '引用来源的回复', [source.url])
    f.store.complete(run, first)
    const next = f.store.start(id, '原始写入历史')
    const raw: ModelMessage[] = [...next.messages, ...prefix.slice(7)]
    f.store.complete(next, raw)
    const reference = associateSources(
      visibleHistory(raw, f.store.reasoningTimings(id)),
      f.store.webSources(id)
    ).map((entry) => ({
      ...entry,
      ...(['replace_text', 'create_file'].includes(entry.toolName ?? '')
        ? { input: undefined }
        : {}),
    }))
    expect((await f.get<Session>(url)).history).toEqual(JSON.parse(JSON.stringify(reference)))
    const { rows, parts } = await allPages(f, id)
    expect(rows).toEqual(JSON.parse(JSON.stringify(reference)))
    // 同一原文的另一会话也不接受绑定当前会话的历史游标。
    const otherRun = f.store.start(other.id, '相同历史')
    f.store.complete(otherRun, raw)
    const latest = await f.get<Session>(url + '?view=page')
    expect(latest.history).toHaveLength(50)
    expect(latest.historyPage?.total).toBe(reference.length)
    expect(latest.historyPage?.hasAttachments).toBe(true)
    const before = latest.historyPage!.previous!
    const earlier = await f.get<HistoryPage>(url + '/history?before=' + before)
    expect(
      (await f.request('/api/sessions/' + other.id + '/history?before=' + before)).status
    ).toBe(400)
    expect((await f.get<HistoryPage>(url + '/history?after=' + earlier.next)).entries).toEqual(
      latest.history
    )
    const query = await f.get<HistoryPage>(
      url + '/history?q=' + encodeURIComponent('唯一附件查询 Σ😀')
    )
    expect(query.matchIndex).toEqual(reference.findIndex((e) => e.text === '唯一附件查询 Σ😀'))
    expect(query.entries.some((e) => e.text === '唯一附件查询 Σ😀')).toBe(true)

    expect(rows.find((r) => r.role === 'reasoning')).toMatchObject({
      text: '实际推理文本',
      durationMs: 123,
      reasoningState: 'done',
    })
    expect(rows.find((r) => r.text === '引用来源的回复')).toMatchObject({
      sources: [source],
      citationUrls: [source.url],
    })
    expect(rows.find((r) => r.callId === 'write-1')).toMatchObject({ toolState: 'output-denied' })
    expect(rows.find((r) => r.callId === 'write-1')?.input).toBeUndefined()
    expect(rows.find((r) => r.role === 'context')?.text).toContain('internal-only-marker')
    const ref = parts.flatMap((p) => p.entries).find((r) => r.callId === 'read-1')?.outputRef
    expect(ref).toBeTruthy()
    expect(
      (await f.request('/api/sessions/' + other.id + '/history-output?ref=' + ref)).status
    ).toBe(400)
    expect(
      (await f.get<{ name: string }[]>(url + '/history-attachments')).map((a) => a.name)
    ).toEqual(['real.txt'])
    const listing = await f.get<Listing>('/api/sessions?q=' + encodeURIComponent('σ😀'))
    const locator = listing.sessions.find((s) => s.id === id)?.searchMatch?.message?.locator
    expect(locator).toBeTruthy()
    const located = await f.get<HistoryPage>(url + '/history?locate=' + locator)
    expect(located.entries.some((r) => r.text === '唯一附件查询 Σ😀')).toBe(true)
    for (const secret of [
      'internal-only-marker',
      'PRIVATE_WRITE_PAYLOAD',
      'attachment private marker',
      '实际推理文本',
    ]) {
      const result = await f.get<Listing>('/api/sessions?q=' + encodeURIComponent(secret))
      expect(result.sessions.some((s) => s.id === id)).toBe(false)
    }
    expect(f.store.history(id)).toEqual(raw)
    const fork = await f.get<{ session: Session }>(url + '/fork?view=page', {})
    expect((await allPages(f, fork.session.id)).rows).toEqual(
      (await f.get<Session>('/api/sessions/' + fork.session.id)).history
    )
    expect(f.store.history(fork.session.id)).toEqual(raw)
    const inherited = (await allPages(f, fork.session.id)).rows
    expect(inherited.find((e) => e.callId === 'write-1')?.input).toBeUndefined()
    expect(JSON.stringify(inherited)).not.toContain('PRIVATE_WRITE_PAYLOAD')
    const appended = f.store.start(id, '并发追加')
    f.store.complete(appended, appended.messages)
    expect((await f.get<HistoryPage>(url + '/history?before=' + before)).entries).toEqual(
      earlier.entries
    )
    expect((await f.get<Session>(url + '?view=page')).history.at(-1)?.text).toBe('并发追加')
    expect(f.store.history(id)).toEqual([...raw, { role: 'user', content: '并发追加' }])
  } finally {
    await f.close()
  }
})

it('SQL 活动尾部审批、拒绝、暂停恢复、追加后历史位置稳定且权威 ModelMessage 不变', async () => {
  const f = await setup()
  try {
    const { id } = await f.make(),
      url = '/api/sessions/' + id
    const seed = f.store.start(id, '初始历史 0')
    const original: ModelMessage[] = [
      ...seed.messages,
      ...Array.from({ length: 119 }, (_, i): ModelMessage => ({
        role: i % 2 ? 'user' : 'assistant',
        content: '初始历史 ' + (i + 1),
      })),
    ]
    f.store.complete(seed, original)
    const first = await f.get<Session>(url + '?view=page')
    const oldCursor = first.historyPage!.previous!
    const earlier = await f.get<HistoryPage>(url + '/history?before=' + oldCursor)
    const run = f.store.start(id, '要求批准')
    const active: ModelMessage[] = [
      ...run.messages,
      {
        role: 'assistant',
        content: [
          {
            type: 'tool-call',
            toolCallId: 'pending',
            toolName: 'create_file',
            input: { path: '.env', text: 'PENDING_PRIVATE' },
          },
          { type: 'tool-approval-request', approvalId: 'pending-a', toolCallId: 'pending' },
        ],
      },
    ]
    f.store.checkpoint(run, active, 'fixture')
    expect((await allPages(f, id)).rows.find((r) => r.callId === 'pending')).toMatchObject({
      toolState: 'input-available',
    })
    f.store.waiting(run, active, [
      {
        id: 'pending-a',
        toolCallId: 'pending',
        tool: 'create_file',
        input: { path: '.env', text: 'PENDING_PRIVATE' },
        fileProposal: null,
      },
    ])
    const awaiting = await allPages(f, id)
    expect(awaiting.rows).toEqual((await f.get<Session>(url)).history)
    expect(awaiting.rows.find((r) => r.callId === 'pending')).toMatchObject({
      toolState: 'approval-requested',
    })
    expect(JSON.stringify(awaiting.rows)).not.toContain('PENDING_PRIVATE')
    f.store.decide(id, 'pending-a', false)
    expect((await allPages(f, id)).rows.find((r) => r.callId === 'pending')).toMatchObject({
      toolState: 'approval-responded',
    })
    const resumed = f.store.claim(id)
    expect((await allPages(f, id)).rows).toEqual((await f.get<Session>(url)).history)
    expect((await allPages(f, id)).rows.find((r) => r.callId === 'pending')).toMatchObject({
      toolState: 'output-denied',
    })
    f.store.pause(resumed)
    expect((await allPages(f, id)).rows).toEqual((await f.get<Session>(url)).history)
    expect(f.store.history(id)).toEqual(original)
    const final = f.store.claim(id)
    const complete: ModelMessage[] = [...final.messages, { role: 'assistant', content: '完成' }]
    f.store.complete(final, complete)
    expect(f.store.history(id)).toEqual(complete)
    expect((await f.get<HistoryPage>(url + '/history?before=' + oldCursor)).entries).toEqual(
      earlier.entries
    )
    expect((await allPages(f, id)).rows).toEqual((await f.get<Session>(url)).history)
  } finally {
    await f.close()
  }
})

it('旧版 schema v1 数据库拒绝打开，不迁移、不覆盖用户历史内容', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-history-v1-')),
    path = join(dir, 'legacy.sqlite')
  try {
    const db = new DatabaseSync(path)
    db.exec(
      'CREATE TABLE sessions(id TEXT PRIMARY KEY,messages TEXT); PRAGMA user_version=1; INSERT INTO sessions VALUES(\'legacy\',\'[{"role":"user","content":"original user data"}]\')'
    )
    db.close()
    const before = await readFile(path)
    expect(() => new AppStore(path)).toThrow(/旧版数据库|新数据目录/)
    expect(await readFile(path)).toEqual(before)
    const readonly = new DatabaseSync(path, { readOnly: true })
    try {
      expect(readonly.prepare('PRAGMA user_version').get()?.user_version).toBe(1)
      expect(readonly.prepare('SELECT messages FROM sessions').get()?.messages).toContain(
        'original user data'
      )
    } finally {
      readonly.close()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('10k 真实分页从 SQLite 有界查询读取，普通 GET 不返回完整 authority JSON', async () => {
  const f = await setup()
  try {
    const { id } = await f.make(),
      url = '/api/sessions/' + id
    const run = f.store.start(id, '初始消息 0')
    const raw: ModelMessage[] = [
      ...run.messages,
      ...Array.from({ length: 9999 }, (_, i): ModelMessage => ({
        role: i % 2 ? 'user' : 'assistant',
        content: '消息 ' + (i + 1),
      })),
    ]
    f.store.complete(run, raw)
    const db = f.store.db,
      prepare = db.prepare.bind(db)
    let delivered = 0,
      rawRows = 0
    const ranges: string[] = []
    const plans: string[][] = []
    const observedPrepare = (sql: string) => {
      const stmt = prepare(sql)
      return new Proxy(stmt, {
        get(target, key) {
          const fn = Reflect.get(target, key, target)
          if (typeof fn !== 'function') return fn
          if (key === 'all' || key === 'get')
            return (...args: unknown[]) => {
              const result: unknown = Reflect.apply(fn, target, args)
              const rows = (Array.isArray(result) ? result : result ? [result] : []) as Record<
                string,
                unknown
              >[]
              if (
                /\bFROM\s+history_entries\b/i.test(sql) &&
                /\bordinal\s*(?:>=|>|BETWEEN)/i.test(sql)
              ) {
                delivered += rows.length
                ranges.push(sql)
                const plan = prepare('EXPLAIN QUERY PLAN ' + sql)
                plans.push(
                  (Reflect.apply(plan.all, plan, args) as { detail: unknown }[]).map((r) =>
                    String(r.detail)
                  )
                )
              }
              if (rows.some((row) => typeof row.messages === 'string')) rawRows++
              return result
            }
          return fn.bind(target)
        },
      })
    }
    Object.defineProperty(db, 'prepare', { configurable: true, value: observedPrepare })
    const session = await f.get<Session>(url + '?view=page')
    expect(session.history).toHaveLength(50)
    const previous = await f.get<HistoryPage>(
      url + '/history?before=' + session.historyPage!.previous
    )
    expect(previous.entries).toHaveLength(50)
    expect(rawRows).toBe(0)
    expect(ranges.length).toBeGreaterThanOrEqual(2)
    expect(
      plans.every((plan) => plan.some((line) => /SEARCH history_entries.*ordinal[<>]/i.test(line)))
    ).toBe(true)
    // 允许每页验证前后游标等常数额外行；禁止 10k 原始元素或完整展示投影。
    expect(delivered).toBeLessThanOrEqual(120)
    Object.defineProperty(db, 'prepare', { configurable: true, value: prepare })
    expect(f.store.history(id)).toEqual(raw)
    const active = f.store.start(id, '活动尾部')
    rawRows = 0
    delivered = 0
    ranges.length = 0
    plans.length = 0
    Object.defineProperty(db, 'prepare', { configurable: true, value: observedPrepare })
    const activePage = await f.get<Session>(url + '?view=page')
    expect(activePage.history.at(-1)?.text).toBe('活动尾部')
    expect(
      (await f.get<HistoryPage>(url + '/history?before=' + activePage.historyPage!.previous))
        .entries
    ).toHaveLength(50)
    expect(rawRows).toBe(0)
    expect(delivered).toBeLessThanOrEqual(120)
    expect(ranges).toHaveLength(2)
    Object.defineProperty(db, 'prepare', { configurable: true, value: prepare })
    f.store.pause(active)
    f.store.abandon(id)
    expect(f.store.history(id)).toEqual(raw)
  } finally {
    await f.close()
  }
}, 30000)

it('冻结模型配置不匹配的只读会话不能显示未授权审批输入；活动大输出更新使旧引用失效', async () => {
  const f = await setup()
  try {
    f.store.ensureSession('readonly', 'incompatible-scope')
    const readonly = f.store.start('readonly', '只读问题')
    const proposal: ModelMessage[] = [
      ...readonly.messages,
      {
        role: 'assistant',
        content: [
          {
            type: 'tool-call',
            toolCallId: 'readonly-write',
            toolName: 'create_file',
            input: { path: 'unsafe', text: 'PRIVATE_READONLY_INPUT' },
          },
          { type: 'tool-approval-request', approvalId: 'readonly-a', toolCallId: 'readonly-write' },
        ],
      },
    ]
    f.store.waiting(readonly, proposal, [
      {
        id: 'readonly-a',
        toolCallId: 'readonly-write',
        tool: 'create_file',
        input: { path: 'unsafe', text: 'PRIVATE_READONLY_INPUT' },
        fileProposal: null,
      },
    ])
    const frozen = await f.get<Session>('/api/sessions/readonly?view=page')
    expect(frozen.readOnly).toBe(true)
    expect(frozen.history.find((e) => e.callId === 'readonly-write')).toMatchObject({
      toolState: 'interrupted',
    })
    expect(JSON.stringify(frozen.history)).not.toContain('PRIVATE_READONLY_INPUT')

    const { id } = await f.make(),
      url = '/api/sessions/' + id
    const run = f.store.start(id, '大输出')
    const messages = (value: string): ModelMessage[] => [
      ...run.messages,
      {
        role: 'assistant',
        content: [
          {
            type: 'tool-call',
            toolCallId: 'read-lazy',
            toolName: 'read_file',
            input: { path: 'file.txt' },
          },
        ],
      },
      {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: 'read-lazy',
            toolName: 'read_file',
            output: { type: 'text', value },
          },
        ],
      },
    ]
    f.store.checkpoint(run, messages('旧'.repeat(3000)), 'one')
    const old = await f.get<Session>(url + '?view=page')
    const oldRef = old.history.find((e) => e.callId === 'read-lazy')?.outputRef
    expect(oldRef).toBeTruthy()
    expect(
      (await f.get<{ output: unknown }>(url + '/history-output?ref=' + oldRef)).output
    ).toEqual({ type: 'text', value: '旧'.repeat(3000) })
    f.store.checkpoint(run, messages('新'.repeat(3000)), 'two')
    expect((await f.request(url + '/history-output?ref=' + oldRef)).status).toBe(400)
    const current = await f.get<Session>(url + '?view=page')
    const newRef = current.history.find((e) => e.callId === 'read-lazy')?.outputRef
    expect(newRef).not.toBe(oldRef)
    expect(
      (await f.get<{ output: unknown }>(url + '/history-output?ref=' + newRef)).output
    ).toEqual({ type: 'text', value: '新'.repeat(3000) })
    f.store.pause(run)
    f.store.abandon(id)
    expect((await f.request(url + '/history-output?ref=' + newRef)).status).toBe(400)
    expect(f.store.history(id)).toEqual([])
  } finally {
    await f.close()
  }
})

it('活动来源与推理事件精确更新局部派生行，检查点前后均与参考投影一致', async () => {
  const f = await setup()
  try {
    const { id } = await f.make()
    const url = '/api/sessions/' + id
    const run = f.store.start(id, '首轮')
    const source = { url: 'https://example.com/first', title: '首轮来源' }
    const secondSource = { url: 'https://example.com/second', title: '次轮来源' }
    const text = '相同推理'
    const first: ModelMessage[] = [
      ...run.messages,
      {
        role: 'assistant',
        content: [
          { type: 'reasoning', text },
          { type: 'text', text: '首轮答案' },
        ],
      },
    ]
    f.store.recordReasoningTiming(run.id, 0, 10, text)
    f.store.recordWebSource(run.id, source)
    f.store.complete(run, first)

    const next = f.store.start(id, '次轮')
    async function compare(raw: ModelMessage[]) {
      const expected = associateSources(
        visibleHistory(raw, f.store.reasoningTimings(id)),
        f.store.webSources(id)
      )
      expect((await f.get<Session>(url)).history).toEqual(JSON.parse(JSON.stringify(expected)))
    }
    f.store.recordWebCitation(next.id, '次轮答案', [secondSource.url]) // 尚无来源
    f.store.recordReasoningTiming(next.id, 1, 11, text) // 尚未有该推理行
    await compare(next.messages)
    f.store.recordWebSource(next.id, secondSource) // 独立来源行
    await compare(next.messages)
    f.store.recordWebCitation(next.id, '次轮答案', [secondSource.url]) // 尚无答案；独立来源不变
    await compare(next.messages)

    const second: ModelMessage[] = [
      ...next.messages,
      {
        role: 'assistant',
        content: [
          { type: 'reasoning', text },
          { type: 'text', text: '次轮答案' },
        ],
      },
      { role: 'assistant', content: '次轮另一答案' },
    ]
    f.store.checkpoint(next, second, 'actual-checkpoint')
    await compare(second)
    f.store.recordReasoningTiming(next.id, 1, 22, text)
    f.store.recordReasoningTiming(next.id, 1, 11, text) // 再次更新回原 duration，不能被旧 row hash 丢弃
    f.store.recordWebSource(next.id, { url: 'https://example.com/third', title: '追加来源' })
    f.store.recordWebCitation(next.id, '次轮另一答案', ['https://example.com/third'])
    await compare(second)
    f.store.complete(next, second)
    await compare(second)
    expect(f.store.history(id)).toEqual(second)
  } finally {
    await f.close()
  }
})
