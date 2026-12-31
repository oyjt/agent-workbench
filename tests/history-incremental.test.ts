import { expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { modelMessageSchema, type ModelMessage } from 'ai'
import { z } from 'zod'
import { AppStore } from '@agent-workbench/core/storage/index'
import { prepareUserContent } from '@agent-workbench/core/agent/attachments'
import {
  committedView,
  indexedFullHistory,
  indexedHistoryPage,
  indexedHistoryOutput,
  historyQuestion,
} from '@agent-workbench/core/storage/history-index'
import { associateSources, visibleHistory } from '@agent-workbench/core/storage/history-projection'
import { historyFixture, seedHistory } from '../benchmarks/history-fixture.ts'

function compare(store: AppStore, session: string, view = committedView) {
  const raw = view === committedView ? store.history(session) : store.sessionMessages(session)
  const reference = associateSources(
    visibleHistory(raw, store.reasoningTimings(session)),
    store.webSources(session)
  )
  expect(indexedFullHistory(store.db, session, view)).toEqual(JSON.parse(JSON.stringify(reference)))
  const page = indexedHistoryPage(store.db, session, view)
  expect(page.total).toBe(reference.length)
  expect(page.entries).toHaveLength(Math.min(50, reference.length))
  for (const row of page.entries)
    if (row.outputRef)
      expect(indexedHistoryOutput(store.db, session, view, row.outputRef).output).toEqual(
        reference[page.start + page.entries.indexOf(row)].output
      )
}

/** 捕获实际读范围；不以测试 hook 替代 SQL 执行。 */
function watchHashes(store: AppStore) {
  const prepare = store.db.prepare.bind(store.db)
  const ranges: number[] = []
  Object.defineProperty(store.db, 'prepare', {
    value(sql: string) {
      const statement = prepare(sql)
      if (sql.includes('SELECT ordinal,row_hash FROM history_entries'))
        return new Proxy(statement, {
          get(target, key) {
            if (key === 'all')
              return (...args: Parameters<typeof target.all>) => {
                ranges.push(Number(args[2]))
                return target.all(...args)
              }
            const result = Reflect.get(target, key, target)
            return typeof result === 'function' ? result.bind(target) : result
          },
        })
      return statement
    },
  })
  return ranges
}

it('真实 10k 已提交历史只投影新轮次，旧游标、搜索、附件、工具输出与参考一致', async () => {
  const store = new AppStore()
  try {
    store.ensureSession('long', 'scope')
    const fixture = await historyFixture(10_000)
    seedHistory(store, 'long', fixture)
    compare(store, 'long')
    const oldPage = indexedHistoryPage(store.db, 'long', committedView)
    const oldRaw = store.history('long')
    const oldQuestion = historyQuestion(store.db, 'long')
    const hashes = watchHashes(store)
    const run = store.start(
      'long',
      await prepareUserContent(
        '追加真实附件 Σ😀',
        [{ name: 'new.txt', data: Buffer.from('attachment evidence').toString('base64') }],
        true
      ),
      {
        hash: 'delta',
        message: { role: 'user', content: '[Workbench 当前运行上下文数据] exact context' },
      }
    )
    const boundary = oldPage.total
    expect(hashes.splice(0)).toEqual([boundary])
    compare(store, 'long', run.id)
    const source = { url: 'https://example.com/only-source', title: '真实来源' }
    store.recordWebSource(run.id, source)
    compare(store, 'long', run.id)
    const first: ModelMessage[] = [
      ...run.messages,
      {
        role: 'assistant',
        content: [
          { type: 'reasoning', text: '新增推理' },
          { type: 'text', text: '真实回答 Σ😀' },
        ],
      },
    ]
    store.checkpoint(run, first, 'call-1')
    expect(hashes.splice(0)).toEqual([boundary])
    store.recordReasoningTiming(run.id, 0, 15, '新增推理')
    store.recordWebCitation(run.id, '真实回答 Σ😀', [source.url])
    compare(store, 'long', run.id)
    const final: ModelMessage[] = [...first, { role: 'assistant', content: '真实回答 Σ😀' }]
    store.complete(run, final)
    expect(hashes.splice(0)).toEqual([boundary])
    compare(store, 'long')
    expect(store.history('long').slice(0, oldRaw.length)).toEqual(oldRaw)
    expect(historyQuestion(store.db, 'long', oldQuestion!.index)).toEqual(oldQuestion)
    expect(
      indexedHistoryPage(store.db, 'long', committedView, { before: oldPage.previous }).end
    ).toBe(oldPage.start)
    expect(
      store.db.prepare('SELECT 1 FROM history_views WHERE session=? AND view=?').get('long', run.id)
    ).toBeUndefined()
  } finally {
    store.close()
  }
}, 30_000)

it('来源独立占位、隐藏上下文、重复 call/approval、历史前缀被改动时保守回退', () => {
  const store = new AppStore()
  try {
    store.ensureSession('proof', 'scope')
    const prior = store.start('proof', '首轮')
    const source = { url: 'https://example.com/first', title: '首轮独立来源' }
    store.recordWebSource(prior.id, source)
    const prefix: ModelMessage[] = [
      ...prior.messages,
      {
        role: 'assistant',
        content: [
          { type: 'reasoning', text: '相同推理' },
          { type: 'tool-call', toolCallId: 'shared', toolName: 'read_file', input: { path: 'a' } },
          { type: 'tool-approval-request', approvalId: 'old-approval', toolCallId: 'shared' },
        ],
      },
      {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: 'shared',
            toolName: 'read_file',
            output: { type: 'text', value: 'a'.repeat(9000) },
          },
        ],
      },
    ]
    store.complete(prior, prefix)
    compare(store, 'proof')
    const boundary = indexedHistoryPage(store.db, 'proof', committedView).total
    const hashes = watchHashes(store)
    const next = store.start('proof', '次轮', {
      hash: 'context',
      message: { role: 'user', content: '[Workbench 当前运行上下文数据] hidden' },
    })
    expect(hashes.splice(0)).toEqual([boundary])
    compare(store, 'proof', next.id)
    const nextSource = { url: 'https://example.com/second', title: '次轮独立来源' }
    store.recordWebSource(next.id, nextSource)
    compare(store, 'proof', next.id)
    const messages: ModelMessage[] = [
      ...next.messages,
      {
        role: 'assistant',
        content: [
          { type: 'reasoning', text: '相同推理' },
          {
            type: 'tool-call',
            toolCallId: 'shared',
            toolName: 'create_file',
            input: { path: '.env', text: 'SECRET_UNVERIFIED' },
          },
          { type: 'tool-approval-request', approvalId: 'new-approval', toolCallId: 'shared' },
        ],
      },
      {
        role: 'tool',
        content: [{ type: 'tool-approval-response', approvalId: 'new-approval', approved: false }],
      },
      { role: 'assistant', content: '真实答复' },
    ]
    store.checkpoint(next, messages, 'new')
    expect(hashes.splice(0)).toEqual([boundary])
    compare(store, 'proof', next.id)
    store.recordWebCitation(next.id, '真实答复', [nextSource.url])
    compare(store, 'proof', next.id)
    // 历史审批 ID 可能在全投影 map 中命中本轮重复 call ID；不能在尾部猜测。
    const crossing: ModelMessage[] = [
      ...messages,
      {
        role: 'tool',
        content: [{ type: 'tool-approval-response', approvalId: 'old-approval', approved: true }],
      },
    ]
    store.checkpoint(next, crossing, 'crossing')
    expect(hashes.splice(0)).toEqual([0])
    compare(store, 'proof', next.id)
    // 不可信检查点改写已提交前缀：完整投影活动视图，旧提交仍不变。
    const changed: ModelMessage[] = [
      { role: 'user', content: '改动的旧文本' },
      ...messages.slice(1),
    ]
    store.checkpoint(next, changed, 'changed')
    expect(hashes.splice(0)).toEqual([0])
    compare(store, 'proof', next.id)
    expect(store.history('proof')[0].content).toBe('首轮')
    store.checkpoint(next, messages, 'restored')
    expect(hashes.splice(0)).toEqual([0]) // 活动旧前缀与 committed 不再一致
    compare(store, 'proof', next.id)
    store.recordReasoningTiming(next.id, 0, 88, '相同推理') // 事件确实修改旧前缀
    store.complete(next, messages)
    expect(hashes.splice(0)).toEqual([0])
    compare(store, 'proof')
    expect(
      indexedFullHistory(store.db, 'proof', committedView).some(
        (e) => e.role === 'reasoning' && e.durationMs === 88
      )
    ).toBe(true)
    expect(JSON.stringify(indexedFullHistory(store.db, 'proof', committedView))).not.toContain(
      'SECRET_UNVERIFIED'
    )
  } finally {
    store.close()
  }
})

it('真实 SQLite 进程退出、回滚、重启及第二连接所有权，原始与索引同一事务', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-history-incremental-crash-'))
  const path = join(dir, 'db.sqlite')
  let store = new AppStore(path)
  try {
    store.ensureSession('crash', 'scope')
    seedHistory(store, 'crash', await historyFixture(100))
    const old = store.history('crash')
    const before = indexedFullHistory(store.db, 'crash', committedView)
    const oldKeys = store.db.prepare('SELECT * FROM history_user_keys ORDER BY raw_index').all()
    const eventCount = store.db.prepare('SELECT count(*) AS n FROM run_events').get()?.n
    store.close()
    const moduleUrl = new URL('../packages/core/src/storage/index.ts', import.meta.url).href
    const childCode = `
      const {AppStore}=await import(${JSON.stringify(moduleUrl)});
      const [path,phase]=process.argv.slice(1);
      const s=new AppStore(path);
      let run;
      if(phase==='complete'){
        run=s.start('crash','实际追加');
        s.checkpoint(run,[...run.messages,{role:'assistant',content:'已提交检查点'}],'checkpoint')
      }
      const prepare=s.db.prepare.bind(s.db);
      Object.defineProperty(s.db,'prepare',{value(sql){
        const stmt=prepare(sql);
        if(sql.includes('INSERT INTO history_entries('))return new Proxy(stmt,{get(t,p){
          if(p==='run')return (...a)=>{t.run(...a);process.exit(37)};
          const v=Reflect.get(t,p,t);return typeof v==='function'?v.bind(t):v
        }});
        return stmt
      }});
      if(phase==='start')s.start('crash','未提交的新轮');
      else s.complete(run,[...run.messages,{role:'assistant',content:'未提交的最终答案'}]);
      process.exit(99);
    `
    const crash = (phase: string) =>
      spawnSync(process.execPath, ['--input-type=module', '-e', childCode, path, phase], {
        encoding: 'utf8',
        timeout: 30_000,
      })
    expect(crash('start').status).toBe(37)
    store = new AppStore(path)
    expect(store.activeRow('crash')).toBeUndefined()
    expect(store.history('crash')).toEqual(old)
    expect(indexedFullHistory(store.db, 'crash', committedView)).toEqual(before)
    expect(store.db.prepare('SELECT * FROM history_user_keys ORDER BY raw_index').all()).toEqual(
      oldKeys
    )
    expect(store.db.prepare('SELECT count(*) AS n FROM run_events').get()?.n).toBe(eventCount)
    store.close()
    expect(crash('complete').status).toBe(37)
    store = new AppStore(path)
    expect(store.history('crash')).toEqual(old)
    expect(indexedFullHistory(store.db, 'crash', committedView)).toEqual(before)
    expect(store.db.prepare('SELECT * FROM history_user_keys ORDER BY raw_index').all()).toEqual(
      oldKeys
    )
    const active = store.activeRow('crash')!
    expect(active.status).toBe('running')
    expect(store.sessionMessages('crash').at(-1)?.content).toBe('已提交检查点')
    compare(store, 'crash', String(active.id))
    const claimed = store.claim('crash')
    const other = new AppStore(path)
    try {
      expect(() => other.start('crash', '不应并行')).toThrow()
      expect(() => other.checkpoint(claimed, claimed.messages, 'wrong-owner')).toThrow()
      expect(other.sessionMessages('crash')).toEqual(claimed.messages)

      // 真正 SQLite abort：完整事务回滚，不覆盖已提交及活动旧检查点。
      const oldActive = indexedFullHistory(store.db, 'crash', claimed.id)
      const oldEvents = store.db.prepare('SELECT * FROM run_events ORDER BY id').all()
      store.db.exec(
        `CREATE TEMP TRIGGER test_abort BEFORE INSERT ON history_entries WHEN NEW.view='committed' BEGIN SELECT raise(ABORT,'test-atomic'); END`
      )
      expect(() =>
        store.complete(claimed, [...claimed.messages, { role: 'assistant', content: '拒绝提交' }])
      ).toThrow(/test-atomic/)
      store.db.exec('DROP TRIGGER test_abort')
      expect(store.history('crash')).toEqual(old)
      expect(indexedFullHistory(store.db, 'crash', committedView)).toEqual(before)
      expect(indexedFullHistory(store.db, 'crash', claimed.id)).toEqual(oldActive)
      expect(store.db.prepare('SELECT * FROM run_events ORDER BY id').all()).toEqual(oldEvents)
      expect(store.db.prepare('SELECT * FROM history_user_keys ORDER BY raw_index').all()).toEqual(
        oldKeys
      )
      store.complete(claimed, [
        ...claimed.messages,
        { role: 'assistant', content: '恢复后真实完成' },
      ])
      compare(store, 'crash')
      expect(store.activeRow('crash')).toBeUndefined()
    } finally {
      other.close()
    }
  } finally {
    try {
      store.close()
    } catch {
      /* 原连接已关闭 */
    }
    await rm(dir, { recursive: true, force: true })
  }
})

it('SDK 已知字段顺序可规范，但任意工具输出对象顺序变更必须回退；schema 2 重开保留活动视图', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-history-order-'))
  const path = join(dir, 'db.sqlite')
  let store = new AppStore(path)
  try {
    store.ensureSession('order', 'scope')
    const run = store.start('order', '第一轮')
    const oldSource = { url: 'https://example.com/old', title: '第一轮唯一来源' }
    store.recordWebSource(run.id, oldSource)
    store.recordWebCitation(run.id, '相同答案', [oldSource.url])
    const raw: ModelMessage[] = [
      ...run.messages,
      {
        role: 'assistant',
        content: [
          { type: 'reasoning', text: '旧推理' },
          {
            type: 'tool-call',
            toolName: 'read_file',
            toolCallId: 'old-call',
            input: { path: 'a' },
          },
        ],
      },
      {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolName: 'read_file',
            toolCallId: 'old-call',
            output: { type: 'json', value: { a: 'a'.repeat(5000), b: 2 } },
          },
        ],
      },
      { role: 'assistant', content: '相同答案' },
    ]
    store.complete(run, raw)
    expect(
      store.db.prepare('SELECT messages FROM sessions WHERE id=?').get('order')?.messages
    ).toBe(JSON.stringify(raw))
    expect(JSON.stringify(store.history('order'))).not.toBe(JSON.stringify(raw)) // 已知 SDK 字段顺序不同
    const boundary = indexedHistoryPage(store.db, 'order', committedView).total
    const oldRef = indexedHistoryPage(store.db, 'order', committedView).entries.find(
      (e) => e.callId === 'old-call'
    )!.outputRef!
    const hashes = watchHashes(store)
    const next = store.start('order', '第二轮')
    expect(hashes.splice(0)).toEqual([boundary])
    const final: ModelMessage[] = [...next.messages, { role: 'assistant', content: '相同答案' }]
    store.checkpoint(next, final, 'canonical')
    expect(hashes.splice(0)).toEqual([boundary])
    const newSource = { url: 'https://example.com/new', title: '第二轮唯一来源' }
    store.recordWebSource(next.id, newSource)
    store.recordWebCitation(next.id, '相同答案', [newSource.url])
    compare(store, 'order', next.id)
    const answers = indexedFullHistory(store.db, 'order', next.id).filter(
      (e) => e.text === '相同答案'
    )
    expect(answers[0].citationUrls).toEqual([oldSource.url])
    expect(answers[1].citationUrls).toEqual([newSource.url])

    const changed = final.map((message, index): ModelMessage =>
      index === 2
        ? {
            role: 'tool',
            content: [
              {
                type: 'tool-result',
                toolName: 'read_file',
                toolCallId: 'old-call',
                output: { type: 'json', value: { b: 2, a: 'a'.repeat(5000) } },
              },
            ],
          }
        : message
    )
    store.checkpoint(next, changed, 'arbitrary-order')
    expect(hashes.splice(0)).toEqual([0])
    compare(store, 'order', next.id)
    expect(() => indexedHistoryOutput(store.db, 'order', next.id, oldRef)).toThrow()
    const newRef = indexedHistoryPage(store.db, 'order', next.id).entries.find(
      (e) => e.callId === 'old-call'
    )!.outputRef!
    expect(newRef).not.toBe(oldRef)
    store.recordReasoningTiming(next.id, 0, 43, '旧推理')
    store.pause(next, '用户暂停')
    store.close()

    // 已有 schema2 文件不迁移；活动旧前缀（含修改、dirty timing row）只能完整回退。
    store = new AppStore(path)
    expect(store.db.prepare('PRAGMA user_version').get()?.user_version).toBe(2)
    const afterReopen = watchHashes(store)
    const claimed = store.claim('order')
    expect(afterReopen.splice(0)).toEqual([0])
    compare(store, 'order', claimed.id)
    expect(indexedHistoryOutput(store.db, 'order', claimed.id, newRef).output).toEqual({
      type: 'json',
      value: { b: 2, a: 'a'.repeat(5000) },
    })
    store.complete(claimed, claimed.messages)
    expect(afterReopen.splice(0)).toEqual([0])
    compare(store, 'order')
    expect(
      store.db.prepare('SELECT messages FROM sessions WHERE id=?').get('order')?.messages
    ).toBe(JSON.stringify(claimed.messages))
  } finally {
    try {
      store.close()
    } catch {
      /* 连接已关闭 */
    }
    await rm(dir, { recursive: true, force: true })
  }
})

it('内部 Run-start 前缀证明不进入公开事件；缺失/修改证明及同长 provider metadata 改写安全回退', () => {
  const store = new AppStore()
  try {
    store.ensureSession('proof-event', 'scope')
    const old = store.start('proof-event', '原始问题')
    const raw: ModelMessage[] = [
      ...old.messages,
      { role: 'assistant', content: '原始回复', providerOptions: { fixture: { value: 'before' } } },
      {
        role: 'assistant',
        content: [
          {
            type: 'tool-call',
            toolName: 'read_file',
            toolCallId: 'old-call',
            input: { path: 'a' },
          },
        ],
      },
      {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolName: 'read_file',
            toolCallId: 'old-call',
            output: { type: 'text', value: 'input' },
          },
        ],
      },
    ]
    store.complete(old, raw)
    expect(JSON.stringify(store.history('proof-event'))).not.toBe(JSON.stringify(raw))
    const boundary = indexedHistoryPage(store.db, 'proof-event', committedView).total
    const hashes = watchHashes(store)
    const run = store.start('proof-event', '追加')
    expect(hashes.splice(0)).toEqual([boundary])
    const data = JSON.parse(
      String(
        store.db
          .prepare("SELECT data FROM run_events WHERE run=? AND type='run.started'")
          .get(run.id)?.data
      )
    )
    expect(data.historyPrefix).toMatchObject({
      session: 'proof-event',
      run: run.id,
      count: raw.length,
      raw: expect.stringMatching(/^[a-f0-9]{64}$/),
      canonical: expect.stringMatching(/^[a-f0-9]{64}$/),
    })
    const publicEvent = store.events('proof-event', run.id).find((e) => e.type === 'run.started')!
    expect(publicEvent.data).not.toHaveProperty('historyPrefix')
    expect(publicEvent.data).toHaveProperty('userMessageHash')
    const final: ModelMessage[] = [...run.messages, { role: 'assistant', content: '新增答复' }]
    const update = store.db.prepare(
      "UPDATE run_events SET data=? WHERE run=? AND type='run.started'"
    )
    // 缺失证明且 raw 字节不等时，完整写投影（无额外 canonical 兼容路径）。
    const { historyPrefix, ...legacy } = data
    update.run(JSON.stringify(legacy), run.id)
    store.checkpoint(run, final, 'legacy')
    expect(hashes.splice(0)).toEqual([0])
    compare(store, 'proof-event', run.id)
    update.run(
      JSON.stringify({ ...legacy, historyPrefix: { ...historyPrefix, canonical: '0'.repeat(64) } }),
      run.id
    )
    store.checkpoint(run, final, 'bad-canonical')
    expect(hashes.splice(0)).toEqual([0])
    update.run(
      JSON.stringify({ ...legacy, historyPrefix: { ...historyPrefix, raw: '0'.repeat(64) } }),
      run.id
    )
    store.checkpoint(run, final, 'bad-raw')
    expect(hashes.splice(0)).toEqual([0])
    compare(store, 'proof-event', run.id)
    update.run(JSON.stringify(data), run.id)
    // 原始消息长度与展示文本相同，但 provider metadata 被改写，不能复用旧前缀证明。
    const changed: ModelMessage[] = final.map((message, index) =>
      index === 1
        ? {
            role: 'assistant',
            content: '原始回复',
            providerOptions: { fixture: { value: 'afters' } },
          }
        : message
    )
    store.checkpoint(run, changed, 'same-length')
    expect(hashes.splice(0)).toEqual([0])
    expect(store.sessionMessages('proof-event')[1]).toMatchObject({
      providerOptions: { fixture: { value: 'afters' } },
    })
    compare(store, 'proof-event', run.id)
    store.complete(run, changed)
    expect(hashes.splice(0)).toEqual([0])
    expect(store.history('proof-event')[1]).toMatchObject({
      providerOptions: { fixture: { value: 'afters' } },
    })
    compare(store, 'proof-event')
  } finally {
    store.close()
  }
})

it('start 返回的 ModelMessages 与实际持久化的规范原文一致', () => {
  const store = new AppStore()
  try {
    store.ensureSession('start-canonical', 'fixture')
    const first = store.start('start-canonical', '第一轮')
    const raw: ModelMessage[] = [
      ...first.messages,
      {
        role: 'assistant',
        content: [
          {
            type: 'tool-call',
            toolCallId: 'canonical-call',
            toolName: 'read_file',
            input: { x: 0, text: '有逗号、引号和数组边界：],"' },
          },
        ],
      },
      {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: 'canonical-call',
            toolName: 'read_file',
            output: { type: 'json', value: { nested: [1, 2] } },
          },
        ],
      },
      { role: 'assistant', content: '完成' },
    ]
    store.complete(first, raw)
    const priorBytes = JSON.stringify(raw).replace('"x":0', '"x":-0')
    store.db.prepare('UPDATE sessions SET messages=? WHERE id=?').run(priorBytes, 'start-canonical')
    const next = store.start('start-canonical', '第二轮')
    const persisted = String(
      store.db.prepare('SELECT messages FROM chat_runs WHERE id=?').get(next.id)?.messages
    )
    expect(next.messages).toStrictEqual(z.array(modelMessageSchema).parse(JSON.parse(persisted)))
    expect(persisted).toContain('"x":0')
    expect(persisted).not.toContain('"x":-0')
    expect(
      store.db.prepare('SELECT messages FROM sessions WHERE id=?').get('start-canonical')?.messages
    ).toBe(priorBytes)
    compare(store, 'start-canonical', next.id)
  } finally {
    store.close()
  }
})
