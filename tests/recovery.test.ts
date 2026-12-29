import { expect, it } from 'vitest'
import { createServer } from 'node:http'
import { once } from 'node:events'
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
}
async function fixture(replies: Reply[]) {
  let calls = 0
  const server = createServer(async (req, res) => {
    for await (const _chunk of req) {
      /* 实际验证 SDK 请求真实到达本地 HTTP。 */
    }
    const reply = replies[calls++] ?? { status: 500 }
    if (reply.status !== 200) {
      res.statusCode = reply.status
      res.setHeader('content-type', 'application/json')
      if (reply.retryAfter !== undefined) res.setHeader('retry-after', reply.retryAfter)
      if (reply.retryAfterMs !== undefined) res.setHeader('retry-after-ms', reply.retryAfterMs)
      res.end(
        JSON.stringify({
          error: { message: 'fixture private error TOKEN_TEST_SECRET', type: 'test' },
        })
      )
      return
    }
    res.setHeader('Content-Type', 'text/event-stream')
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
  const model = createModel({
    provider: 'compatible',
    baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    apiKey: 'fixture-api-key',
    model: 'mock',
  })
  return {
    model,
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
  { name: '服务端错误', replies: [{ status: 503 }], calls: 1, cause: 'provider_connection' },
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
