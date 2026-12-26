import { expect, it } from 'vitest'
import { mkdtemp, appendFile, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { MockLanguageModelV4 } from 'ai/test'
import { simulateReadableStream, tool, type ModelMessage } from 'ai'
import { z } from 'zod'
import { AppStore, QueuedTurnConflict } from '@agent-workbench/core/storage/index'
import { streamChat, type Environment } from '@agent-workbench/core/agent/chat'
import { compactContext, ContextLimitError } from '@agent-workbench/core/agent/context'

const usage = {
  inputTokens: { total: 3, noCache: 3, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 2, text: 2, reasoning: undefined },
}
const stop = { unified: 'stop' as const, raw: 'stop' }
function requestModel() {
  return new MockLanguageModelV4({
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [
          {
            type: 'tool-call',
            toolCallId: 'effect-call',
            toolName: 'mcp_mock_effect',
            input: '{"value":"x"}',
          },
          { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage },
        ],
      }),
    }),
  })
}
function answer(fail = false) {
  return new MockLanguageModelV4({
    doStream: async () => {
      if (fail) throw Error('模拟模型暂时失败')
      return {
        stream: simulateReadableStream({
          chunks: [
            { type: 'text-start', id: 't' },
            { type: 'text-delta', id: 't', delta: '已完成' },
            { type: 'text-end', id: 't' },
            { type: 'finish', finishReason: stop, usage },
          ],
        }),
      }
    },
  })
}
async function paths() {
  const dir = await mkdtemp(join(tmpdir(), 'aw-persistent-'))
  return { dir, db: join(dir, 'workbench.sqlite'), marker: join(dir, 'marker.txt') }
}
function environment(marker: string): Environment {
  return {
    tools: {
      mcp_mock_effect: tool({
        description: '模拟外部变更',
        inputSchema: z.object({ value: z.string() }),
        execute: async () => {
          await appendFile(marker, 'effect\n')
          return { ok: true }
        },
      }),
    },
    policy: {},
    close: async () => {},
  }
}
it('批准先落盘，重新打开 SQLite 后继续官方 Agent，已成功工具结果不重放', async () => {
  const { dir, db, marker } = await paths()
  let store = new AppStore(db)
  const env = environment(marker)
  try {
    store.ensureSession('s', 'scope')
    let run = store.start('s', '执行外部变更')
    expect((await streamChat(store, run, requestModel(), env, 64_000, () => {})).status).toBe(
      'awaiting'
    )
    const pending = store.state('s').approvals!
    expect(pending[0].decision).toBeUndefined()
    store.decide('s', pending[0].id, true)
    store.close()
    store = new AppStore(db)
    expect(store.state('s').approvals?.[0].decision).toBe(true)
    run = store.claim('s')
    // resume 上一份已批准记录，工具执行成功但随后的模型请求故障。
    expect((await streamChat(store, run, answer(true), env, 64_000, () => {})).status).toBe(
      'paused'
    )
    expect(await readFile(marker, 'utf8')).toBe('effect\n')
    store.close()
    store = new AppStore(db)
    run = store.claim('s')
    const resumed = await streamChat(store, run, answer(), env, 64_000, () => {})
    expect(resumed).toEqual({ status: 'completed' })
    expect(await readFile(marker, 'utf8')).toBe('effect\n')
    expect(store.history('s').some((m) => m.role === 'assistant')).toBe(true)
    store.decide('s', pending[0].id, true) // 客户端丢响应后的同一批准是幂等的
    expect(() => store.decide('s', pending[0].id, false)).toThrow()
    expect(store.state('s').status).toBe('idle')
  } finally {
    store.close()
    await rm(dir, { recursive: true, force: true })
  }
})
it('独立进程在副作用与结果记账之间退出：未知状态拒绝重跑', async () => {
  const { dir, db, marker } = await paths()
  execFileSync(process.execPath, [
    fileURLToPath(new URL('./fixtures/storage-crash.ts', import.meta.url)),
    db,
    marker,
  ])
  const store = new AppStore(db)
  try {
    const run = store.claim('crash')
    expect(run.status).toBe('reconcile')
    expect(() => store.claimEffect(run.id, 'effect', 'mcp_mock_effect', { value: 'x' })).toThrow(
      '所有权'
    )
    expect(
      (await streamChat(store, run, answer(), environment(marker), 64_000, () => {})).status
    ).toBe('reconcile')
    expect(await readFile(marker, 'utf8')).toBe('effect\n')
    store.abandon('crash')
    expect(store.state('crash').status).toBe('idle')
  } finally {
    store.close()
    await rm(dir, { recursive: true, force: true })
  }
}, 20_000)
it('同一会话不允许并发 owner，配置作用域不混用，不确定工具结果明确阻塞', async () => {
  const { dir, db } = await paths(),
    a = new AppStore(db),
    b = new AppStore(db)
  try {
    a.ensureSession('s', 'scope')
    expect(() => b.ensureSession('s', 'other')).toThrow('配置')
    const run = a.start('s', '写文件')
    expect(() => b.claim('s')).toThrow('运行')
    expect(() => b.start('s', '重复')).toThrow()
    expect(
      a.claimEffect(run.id, 'write1', 'create_file', { path: 'test.txt', text: 'hello' })
    ).toEqual({ kind: 'execute' })
    a.finishEffect(run.id, 'write1', { ok: true })
    a.pause(run)
    expect(b.claim('s').status).toBe('reconcile')
  } finally {
    a.close()
    b.close()
    await rm(dir, { recursive: true, force: true })
  }
})
it('官方上下文 compaction 保留用户约束、当前审批和工具链，原历史不变', () => {
  const messages: ModelMessage[] = [
    { role: 'user', content: '必须只读，不要修改文件' },
    { role: 'assistant', content: '旧回答'.repeat(5000) },
    { role: 'user', content: '计算' },
    {
      role: 'assistant',
      content: [
        { type: 'tool-call', toolCallId: 'x', toolName: 'sum', input: { numbers: [1, 2] } },
      ],
    },
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: 'x',
          toolName: 'sum',
          output: { type: 'text', value: '3' },
        },
      ],
    },
  ]
  const archives: unknown[] = []
  const result = compactContext(messages, 1500, (value) => {
    archives.push(value)
    return 'ref' + archives.length
  })
  expect(JSON.stringify(result)).toContain('必须只读，不要修改文件')
  expect(JSON.stringify(result)).toContain('toolCallId":"x')
  expect(archives.length).toBeGreaterThan(0)
  expect(messages).toHaveLength(5)
  expect(() =>
    compactContext([{ role: 'user', content: '长'.repeat(5000) }], 1000, (value) => String(value))
  ).toThrow(ContextLimitError)
})

it('队列事务核对实际最新完成 Run，阻止重复领取、暂停和后台未决任务', () => {
  const store = new AppStore()
  try {
    store.ensureSession('q', 'scope')
    const first = store.start('q', '初次')
    store.complete(first, [...first.messages, { role: 'assistant', content: '完成' }])
    const queued = store.start('q', '队列一', undefined, 'auto', { chatMode: 'agent' }, first.id)
    expect(() =>
      store.start('q', '并行队列', undefined, 'auto', { chatMode: 'agent' }, first.id)
    ).toThrow()
    const job = store.createJob(queued, '后台任务')
    store.complete(queued, [...queued.messages, { role: 'assistant', content: '完成' }])
    expect(() =>
      store.start('q', '旧令牌', undefined, 'auto', { chatMode: 'agent' }, first.id)
    ).toThrow(QueuedTurnConflict)
    expect(() =>
      store.start('q', '未决后台', undefined, 'auto', { chatMode: 'agent' }, queued.id)
    ).toThrow(QueuedTurnConflict)
    store.finishJob(job, 'succeeded', {})
    const paused = store.start('q', '暂停轮', undefined, 'auto', { chatMode: 'agent' }, queued.id)
    store.pause(paused)
    expect(() =>
      store.start('q', '禁止暂停自动发送', undefined, 'auto', { chatMode: 'agent' }, paused.id)
    ).toThrow()
    expect(store.listRuns('q')).toHaveLength(3)
  } finally {
    store.close()
  }
})
