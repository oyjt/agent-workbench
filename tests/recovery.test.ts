import { expect, it } from 'vitest'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import type { AddressInfo } from 'node:net'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { tool } from 'ai'
import { z } from 'zod'
import { AppStore } from '@agent-workbench/core/storage/index'
import { streamChat, type Environment } from '@agent-workbench/core/agent/chat'
import { createModel } from '@agent-workbench/core/providers/index'
import { runProjectProcess } from '../packages/core/src/workspace/process.ts'

type Reply = {
  status: number
  retryAfter?: string
  retryAfterMs?: string
  toolCall?: boolean
  toolArgs?: string
  code?: string
  mode?: 'no-headers' | 'heartbeat' | 'idle' | 'steady' | 'missing-finish' | 'drop'
  gap?: number
}
async function fixture(replies: Reply[], headersMs?: number) {
  let calls = 0,
    closed = 0
  const server = createServer(async (req, res) => {
    for await (const _chunk of req) {
      /* 实际验证 SDK 请求真实到达本地 HTTP。 */
    }
    const reply = replies[calls++] ?? { status: 500 }
    res.once('close', () => {
      closed++
    })
    if (reply.mode === 'no-headers') return
    if (reply.status !== 200) {
      res.statusCode = reply.status
      res.setHeader('content-type', 'application/json')
      if (reply.retryAfter !== undefined) res.setHeader('retry-after', reply.retryAfter)
      if (reply.retryAfterMs !== undefined) res.setHeader('retry-after-ms', reply.retryAfterMs)
      res.end(
        JSON.stringify({
          error: {
            message: 'fixture private error TOKEN_TEST_SECRET',
            type: reply.code ?? 'test',
            code: reply.code,
          },
        })
      )
      return
    }
    res.setHeader('Content-Type', 'text/event-stream')
    const gap = reply.gap ?? 25
    const chunk = (choice: { delta: Record<string, unknown>; finish_reason: string | null }) =>
      res.write(
        'data: ' +
          JSON.stringify({
            id: 'fixture',
            object: 'chat.completion.chunk',
            created: 1,
            model: 'mock',
            choices: [{ index: 0, ...choice }],
          }) +
          '\n\n'
      )
    if (reply.mode && reply.mode !== 'steady') {
      res.flushHeaders()
      if (reply.mode !== 'heartbeat')
        chunk({ delta: { content: '部分真实输出' }, finish_reason: null })
      if (reply.mode === 'missing-finish') {
        res.end()
        return
      }
      if (reply.mode === 'drop') {
        await delay(20)
        res.destroy()
        return
      }
      const interval = setInterval(() => {
        res.write(': heartbeat\n\n')
        chunk({ delta: { content: '' }, finish_reason: null })
      }, gap)
      res.once('close', () => clearInterval(interval))
      return
    }
    if (reply.mode === 'steady') {
      res.flushHeaders()
      for (let i = 0; i < 6; i++) {
        if (res.destroyed) return
        chunk({ delta: { content: '持续' }, finish_reason: null })
        await delay(gap)
      }
    }
    const chunks = reply.toolCall
      ? [
          { delta: { role: 'assistant' }, finish_reason: null },
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: 'effect-1',
                  type: 'function',
                  function: {
                    name: 'mcp_fixture_effect',
                    arguments: reply.toolArgs ?? '{"value":"x"}',
                  },
                },
              ],
            },
            finish_reason: null,
          },
          { delta: {}, finish_reason: 'tool_calls' },
        ]
      : [
          { delta: { role: 'assistant' }, finish_reason: null },
          { delta: { content: '本地真实 HTTP 成功' }, finish_reason: null },
          { delta: {}, finish_reason: 'stop' },
        ]
    for (const choice of chunks)
      res.write(
        'data: ' +
          JSON.stringify({
            id: 'fixture',
            object: 'chat.completion.chunk',
            created: 1,
            model: 'mock',
            choices: [{ index: 0, ...choice }],
          }) +
          '\n\n'
      )
    res.write(
      'data: ' +
        JSON.stringify({
          id: 'fixture',
          object: 'chat.completion.chunk',
          created: 1,
          model: 'mock',
          choices: [],
          usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
        }) +
        '\n\n'
    )
    res.end('data: [DONE]\n\n')
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const model = createModel(
    {
      provider: 'compatible',
      baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
      apiKey: 'fixture-api-key',
      model: 'mock',
    },
    headersMs
  )
  return {
    model,
    closed: () => closed,
    calls: () => calls,
    close: async () => {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}
const env: Environment = { tools: {}, policy: {}, close: async () => {} }

it('真实 HTTP 429 明确拒绝后安全重试恰一次；持久化真实调用次数及未知用量', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-recovery-http-'))
  const db = join(dir, 'db.sqlite')
  let store = new AppStore(db)
  const http = await fixture([{ status: 429, retryAfter: '0' }, { status: 200 }])
  try {
    store.ensureSession('s', 'scope')
    const run = store.start('s', '测试恢复')
    expect((await streamChat(store, run, http.model, env, 64000, () => {})).status).toBe(
      'completed'
    )
    expect(http.calls()).toBe(2)
    expect(store.modelCalls('s')).toHaveLength(2)
    expect(store.modelCalls('s')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ status: 'rejected', usage: null }),
        expect.objectContaining({
          status: 'completed',
          usage: expect.objectContaining({ totalTokens: 12 }),
        }),
      ])
    )
    expect(store.recovery(run.id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          cause: 'provider_rate_limit',
          strategy: 'retry',
          outcome: 'started',
        }),
        expect.objectContaining({
          cause: 'provider_rate_limit',
          strategy: 'retry',
          outcome: 'stream_opened',
        }),
      ])
    )
    const observed = store.recovery(run.id)
    expect(JSON.stringify(observed)).not.toContain('TOKEN_TEST_SECRET')
    expect(JSON.stringify(observed)).not.toContain('fixture-api-key')
    store.close()
    store = new AppStore(db)
    expect(store.recovery(run.id)).toEqual(observed)
    expect(store.modelCalls('s')).toHaveLength(2)
  } finally {
    store.close()
    await http.close()
    await rm(dir, { recursive: true, force: true })
  }
})

it.each([
  {
    name: '再次限流',
    replies: [
      { status: 429, retryAfter: '0' },
      { status: 429, retryAfter: '0' },
    ],
    calls: 2,
    cause: 'provider_rate_limit',
  },
  {
    name: '毫秒头要求长等待',
    replies: [{ status: 429, retryAfter: '0', retryAfterMs: '60000' }],
    calls: 1,
    cause: 'provider_rate_limit',
  },
  {
    name: '毫秒头格式无效',
    replies: [{ status: 429, retryAfterMs: 'unknown' }],
    calls: 1,
    cause: 'provider_rate_limit',
  },
  { name: '未证明短暂的429', replies: [{ status: 429 }], calls: 1, cause: 'provider_rate_limit' },
  {
    name: '余额/配额 429',
    replies: [{ status: 429, retryAfter: '0', code: 'insufficient_quota' }],
    calls: 1,
    cause: 'provider_quota',
  },
  { name: '余额/配额 402', replies: [{ status: 402 }], calls: 1, cause: 'provider_quota' },
  { name: '鉴权失败', replies: [{ status: 401 }], calls: 1, cause: 'provider_auth' },
  { name: '访问拒绝', replies: [{ status: 403 }], calls: 1, cause: 'provider_auth' },
  { name: '请求错误', replies: [{ status: 400 }], calls: 1, cause: 'provider_request' },
  {
    name: '上下文超限',
    replies: [{ status: 400, code: 'context_length_exceeded' }],
    calls: 1,
    cause: 'provider_context',
  },
  { name: '服务端错误', replies: [{ status: 503 }], calls: 1, cause: 'provider_server' },
  {
    name: '过长等待',
    replies: [{ status: 429, retryAfter: '60' }],
    calls: 1,
    cause: 'provider_rate_limit',
  },
  {
    name: '无效等待',
    replies: [{ status: 429, retryAfter: 'not-a-valid-wait' }],
    calls: 1,
    cause: 'provider_rate_limit',
  },
])('实际 HTTP：$name 不继续重试', async ({ replies, calls, cause }) => {
  const store = new AppStore()
  const http = await fixture(replies)
  try {
    store.ensureSession('s', 'scope')
    const run = store.start('s', '测试失败')
    expect((await streamChat(store, run, http.model, env, 64000, () => {})).status).toBe('paused')
    expect(http.calls()).toBe(calls)
    expect(store.state('s').reason).toBe(cause)
    if (replies[0].status === 429 && cause === 'provider_quota')
      expect(store.modelCalls('s')).toEqual([
        expect.objectContaining({ status: 'rejected', usage: null }),
      ])
    expect(store.recovery(run.id)).toContainEqual(
      expect.objectContaining({ cause, strategy: 'escalate', outcome: 'blocked' })
    )
    expect(
      store.recovery(run.id).filter((r) => r.strategy === 'retry' && r.outcome === 'failed')
    ).toHaveLength(calls === 2 ? 1 : 0)
    expect(JSON.stringify(store.recovery(run.id))).not.toContain('TOKEN_TEST_SECRET')
  } finally {
    store.close()
    await http.close()
  }
})

it('已有审批与效果记录的恢复：再次 429 不自动重试，也不重复执行副作用', async () => {
  const store = new AppStore()
  const http = await fixture([
    { status: 200, toolCall: true },
    { status: 429, retryAfter: '0' },
    { status: 200 },
  ])
  let effects = 0
  const tools: Environment = {
    ...env,
    tools: {
      mcp_fixture_effect: tool({
        description: 'fixture',
        inputSchema: z.object({ value: z.string() }),
        execute: async () => ({ count: ++effects }),
      }),
    },
  }
  try {
    store.ensureSession('s', 'scope')
    const run = store.start('s', '待批准工具')
    expect((await streamChat(store, run, http.model, tools, 64000, () => {})).status).toBe(
      'awaiting'
    )
    expect(effects).toBe(0)
    store.decide('s', store.pending(run.id)[0].id, true)
    const resumed = store.claim('s')
    const result = await streamChat(store, resumed, http.model, tools, 64000, () => {})
    expect(['paused', 'reconcile']).toContain(result.status)
    expect(http.calls()).toBe(2)
    expect(effects).toBe(1)
    expect(store.recovery(run.id).some((r) => r.strategy === 'retry')).toBe(false)
    expect(store.recovery(run.id)).toContainEqual(expect.objectContaining({ strategy: 'resume' }))
  } finally {
    store.close()
    await http.close()
  }
})

it('真实独立进程副作用后记账前退出：reconcile 不打模型、不再次执行；普通人工恢复也无自动重试', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-recovery-crash-'))
  const db = join(dir, 'db.sqlite'),
    marker = join(dir, 'marker.txt')
  const http = await fixture([{ status: 429, retryAfter: '0' }, { status: 200 }])
  execFileSync(
    process.execPath,
    [fileURLToPath(new URL('./fixtures/storage-crash.ts', import.meta.url)), db, marker],
    { timeout: 20000 }
  )
  const store = new AppStore(db)
  try {
    const crash = store.claim('crash')
    expect(crash.status).toBe('reconcile')
    expect(() => store.claimEffect(crash.id, 'effect', 'mcp_mock_effect', { value: 'x' })).toThrow(
      '所有权'
    )
    expect((await streamChat(store, crash, http.model, env, 64000, () => {})).status).toBe(
      'reconcile'
    )
    expect(http.calls()).toBe(0)
    expect(await readFile(marker, 'utf8')).toBe('effect\n')
    expect(store.recovery(crash.id)).toContainEqual(
      expect.objectContaining({ strategy: 'reconcile', outcome: 'blocked' })
    )
    store.abandon('crash')
    expect(store.state('crash').status).toBe('idle')
    store.ensureSession('s', 'scope')
    const run = store.start('s', '人工恢复')
    store.attempt(run)
    store.pause(run)
    expect(
      (await streamChat(store, store.claim('s'), http.model, env, 64000, () => {})).status
    ).toBe('paused')
    expect(http.calls()).toBe(1)
    expect(store.recovery(run.id).some((r) => r.strategy === 'retry')).toBe(false)
  } finally {
    store.close()
    await http.close()
    await rm(dir, { recursive: true, force: true })
  }
}, 30000)

it('实际 SDK 校验错误返回重新规划证据，不调用无效参数的工具', async () => {
  const store = new AppStore()
  const http = await fixture([
    { status: 200, toolCall: true, toolArgs: '{"value":123}' },
    { status: 200 },
  ])
  let calls = 0
  const tools: Environment = {
    ...env,
    tools: {
      mcp_fixture_effect: tool({
        description: 'fixture',
        inputSchema: z.object({ value: z.string() }),
        execute: async () => ({ count: ++calls }),
      }),
    },
  }
  try {
    store.ensureSession('invalid', 'scope')
    const run = store.start('invalid', '无效参数')
    const result = await streamChat(store, run, http.model, tools, 64000, () => {})
    expect(calls).toBe(0)
    expect(['completed', 'paused']).toContain(result.status)
    expect(store.recovery(run.id)).toContainEqual(
      expect.objectContaining({ cause: 'tool_input', strategy: 'replan' })
    )
  } finally {
    store.close()
    await http.close()
  }
})

it('真实已批准子进程超时：终止后记录超时和 reconcile，不自动执行第二次', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-recovery-timeout-'))
  const store = new AppStore()
  const http = await fixture([{ status: 200, toolCall: true }, { status: 200 }])
  let executions = 0
  const tools: Environment = {
    ...env,
    tools: {
      mcp_fixture_effect: tool({
        description: 'fixture timeout',
        inputSchema: z.object({ value: z.string() }),
        execute: async (_value, o) => {
          executions++
          return runProjectProcess(
            dir,
            [process.execPath, '-e', 'setTimeout(()=>{},2000)'],
            o.abortSignal,
            50,
            'trusted'
          )
        },
      }),
    },
  }
  try {
    store.ensureSession('timeout', 'scope')
    const run = store.start('timeout', '已批准的超时测试')
    expect((await streamChat(store, run, http.model, tools, 64000, () => {})).status).toBe(
      'awaiting'
    )
    store.decide('timeout', store.pending(run.id)[0].id, true)
    expect(
      (await streamChat(store, store.claim('timeout'), http.model, tools, 64000, () => {})).status
    ).toBe('reconcile')
    expect(executions).toBe(1)
    expect(store.recovery(run.id)).toContainEqual(
      expect.objectContaining({ cause: 'tool_timeout', strategy: 'escalate' })
    )
    expect(store.recovery(run.id)).toContainEqual(
      expect.objectContaining({ cause: 'unknown_effect', strategy: 'reconcile' })
    )
    expect(store.claim('timeout').status).toBe('reconcile')
    expect(executions).toBe(1)
  } finally {
    store.close()
    await http.close()
    await rm(dir, { recursive: true, force: true })
  }
})

it('真实 HTTP 429 也计入请求上限，Steps=1 不得发出第二请求', async () => {
  const http = await fixture([{ status: 429, retryAfter: '0' }, { status: 200 }])
  const store = new AppStore()
  try {
    store.ensureSession('one', 'scope')
    const run = store.start('one', '测试拒绝')
    const limits = { steps: 1, tokens: 200000, timeout: 180000, output: 32768 }
    expect(
      (await streamChat(store, run, http.model, env, 64000, () => {}, undefined, { limits })).status
    ).toBe('paused')
    expect(http.calls()).toBe(1)
    expect(store.modelCalls('one')).toEqual([
      expect.objectContaining({ status: 'rejected', usage: null }),
    ])
    expect(
      (
        await streamChat(store, store.claim('one'), http.model, env, 64000, () => {}, undefined, {
          limits,
        })
      ).message
    ).toContain('Steps')
    expect(http.calls()).toBe(1)
  } finally {
    store.close()
    await http.close()
  }
})

const shortTimeouts = { firstChunkMs: 100, chunkMs: 100, toolMs: 1000 }
it.each([
  { mode: 'no-headers', cause: 'provider_headers_timeout' },
  { mode: 'heartbeat', cause: 'provider_first_event_timeout' },
  { mode: 'idle', cause: 'provider_stream_idle_timeout' },
  { mode: 'missing-finish', cause: 'provider_missing_finish' },
  { mode: 'drop', cause: 'provider_stream_interrupted' },
] as const)('真实 SDK HTTP $mode 不重试、不中断后误判成功', async ({ mode, cause }) => {
  const store = new AppStore()
  const http = await fixture([{ status: 200, mode }], 300)
  try {
    store.ensureSession('timeout', 'scope')
    const run = store.start('timeout', '测试超时')
    const parts: unknown[] = []
    const result = await streamChat(
      store,
      run,
      http.model,
      env,
      64000,
      (p) => parts.push(p),
      undefined,
      { timeouts: shortTimeouts }
    )
    expect(result.status).toBe('paused')
    expect(http.calls()).toBe(1)
    expect(store.recovery(run.id)).toContainEqual(
      expect.objectContaining({ cause, strategy: 'escalate' })
    )
    expect(store.state('timeout').reason).toBe(cause)
    expect(JSON.stringify(parts)).not.toContain('TOKEN_TEST_SECRET')
    expect(store.state('timeout').status).toBe('paused')
    await expect.poll(() => http.closed()).toBe(1)
  } finally {
    store.close()
    await http.close()
  }
})
it('真实有效输出持续超过 idle 上限仍完成；Run 累计截止与用户取消独立', async () => {
  const store = new AppStore()
  const http = await fixture(
    [
      { status: 200, mode: 'steady', gap: 45 },
      { status: 200, mode: 'heartbeat' },
      { status: 200, mode: 'no-headers' },
    ],
    3000
  )
  try {
    store.ensureSession('steady', 'scope')
    expect(
      (
        await streamChat(
          store,
          store.start('steady', '持续输出'),
          http.model,
          env,
          64000,
          () => {},
          undefined,
          { timeouts: shortTimeouts }
        )
      ).status
    ).toBe('completed')
    store.ensureSession('deadline', 'scope')
    const deadline = store.start('deadline', '累计时间')
    expect(
      (
        await streamChat(store, deadline, http.model, env, 64000, () => {}, undefined, {
          timeouts: { ...shortTimeouts, firstChunkMs: 5000 },
          limits: { steps: 8, tokens: 200000, timeout: 300, output: 32768 },
        })
      ).status
    ).toBe('paused')
    expect(store.recovery(deadline.id)).toContainEqual(
      expect.objectContaining({ cause: 'run_deadline' })
    )
    expect(store.state('deadline').reason).toBe('budget-time')
    store.ensureSession('cancel', 'scope')
    const cancelled = store.start('cancel', '取消')
    const controller = new AbortController()
    const pending = streamChat(
      store,
      cancelled,
      http.model,
      env,
      64000,
      () => {},
      controller.signal,
      { timeouts: shortTimeouts }
    )
    await expect.poll(() => http.calls()).toBe(3)
    controller.abort()
    expect((await pending).status).toBe('paused')
    expect(store.recovery(cancelled.id)).toContainEqual(
      expect.objectContaining({ cause: 'cancelled' })
    )
    expect(http.calls()).toBe(3)
    await expect.poll(() => http.closed()).toBe(3)
  } finally {
    store.close()
    await http.close()
  }
})
it('已批准真实 SDK 工具超时独立于模型流；副作用未知，不重放', async () => {
  const store = new AppStore()
  const http = await fixture([{ status: 200, toolCall: true }, { status: 200 }])
  let calls = 0
  let cancelled = false
  const tools: Environment = {
    ...env,
    tools: {
      mcp_fixture_effect: tool({
        description: '真实本地协作式等待',
        inputSchema: z.object({ value: z.string() }),
        execute: async (_, options) => {
          calls++
          try {
            await delay(500, undefined, { signal: options.abortSignal })
          } catch (error) {
            cancelled = true
            throw error
          }
          return { ok: true }
        },
      }),
    },
  }
  try {
    store.ensureSession('tools', 'scope')
    const run = store.start('tools', '超时工具')
    const options = { timeouts: { ...shortTimeouts, toolMs: 150 } }
    expect(
      (await streamChat(store, run, http.model, tools, 64000, () => {}, undefined, options)).status
    ).toBe('awaiting')
    store.decide('tools', store.pending(run.id)[0].id, true)
    expect(
      (
        await streamChat(
          store,
          store.claim('tools'),
          http.model,
          tools,
          64000,
          () => {},
          undefined,
          options
        )
      ).status
    ).toBe('reconcile')
    await expect.poll(() => cancelled).toBe(true)
    expect(calls).toBe(1)
    expect(http.calls()).toBe(1)
    expect(store.recovery(run.id)).toContainEqual(
      expect.objectContaining({ cause: 'tool_timeout' })
    )
    expect(store.claim('tools').status).toBe('reconcile')
    expect(calls).toBe(1)
  } finally {
    store.close()
    await http.close()
  }
})

it('工具耗时超过模型 idle 不误判；不合作的超时工具迟到结果不得完成账本', async () => {
  const store = new AppStore()
  const http = await fixture([
    { status: 200, toolCall: true },
    { status: 200 },
    { status: 200, toolCall: true },
  ])
  let calls = 0,
    late = 0
  const tools: Environment = {
    ...env,
    tools: {
      mcp_fixture_effect: tool({
        description: '真实本地延迟，第二次不合作',
        inputSchema: z.object({ value: z.string() }),
        execute: async () => {
          calls++
          await delay(250)
          if (calls === 2) late++
          return { ok: true }
        },
      }),
    },
  }
  try {
    store.ensureSession('healthy', 'scope')
    const good = store.start('healthy', '工具执行')
    expect(
      (
        await streamChat(store, good, http.model, tools, 64000, () => {}, undefined, {
          timeouts: shortTimeouts,
        })
      ).status
    ).toBe('awaiting')
    store.decide('healthy', store.pending(good.id)[0].id, true)
    expect(
      (
        await streamChat(
          store,
          store.claim('healthy'),
          http.model,
          tools,
          64000,
          () => {},
          undefined,
          { timeouts: shortTimeouts }
        )
      ).status
    ).toBe('completed')
    expect(calls).toBe(1)
    expect(http.calls()).toBe(2)
    store.ensureSession('late', 'scope')
    const unknown = store.start('late', '不合作的工具')
    const opts = { timeouts: { ...shortTimeouts, toolMs: 70 } }
    expect(
      (await streamChat(store, unknown, http.model, tools, 64000, () => {}, undefined, opts)).status
    ).toBe('awaiting')
    store.decide('late', store.pending(unknown.id)[0].id, true)
    expect(
      (
        await streamChat(
          store,
          store.claim('late'),
          http.model,
          tools,
          64000,
          () => {},
          undefined,
          opts
        )
      ).status
    ).toBe('reconcile')
    expect(late).toBe(0)
    expect(store.hasUnknown(unknown.id)).toBe(true)
    await expect.poll(() => late).toBe(1)
    expect(store.hasUnknown(unknown.id)).toBe(true)
    expect(store.state('late').status).toBe('reconcile')
    expect(store.claim('late').status).toBe('reconcile')
    expect(calls).toBe(2)
    expect(http.calls()).toBe(3)
  } finally {
    store.close()
    await http.close()
  }
})

it('真实本地连接失败与上游流中断区分，均不重试', async () => {
  const http = await fixture([])
  await http.close()
  const store = new AppStore()
  try {
    store.ensureSession('closed', 'scope')
    const run = store.start('closed', '连接不可用')
    expect((await streamChat(store, run, http.model, env, 64000, () => {})).status).toBe('paused')
    expect(store.state('closed').reason).toBe('provider_connection')
    expect(store.modelCalls('closed')).toHaveLength(1)
    expect(store.recovery(run.id)).toContainEqual(
      expect.objectContaining({ cause: 'provider_connection', strategy: 'escalate' })
    )
  } finally {
    store.close()
  }
})
