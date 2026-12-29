import { it, expect } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { startWebModel } from './fixtures/web-model.ts'
import { createModel } from '@agent-workbench/core/providers/index'
import { MockLanguageModelV4 } from 'ai/test'
import { simulateReadableStream } from 'ai'
import { openEnvironment } from '@agent-workbench/core/agent/environment'
import { runLimits } from '@agent-workbench/core/agent/limits'
import { streamChat } from '@agent-workbench/core/agent/chat'
import { AppStore } from '@agent-workbench/core/storage/index'
it('资源配置默认、显式与 auto 严格校验，运行 Token 上限达到后不继续模型调用或盲目恢复', async () => {
  expect(runLimits({}).output).toBe(32768)
  expect(runLimits({ AGENT_MAX_OUTPUT_TOKENS: '65536' }).output).toBe(65536)
  expect(runLimits({ AGENT_MAX_OUTPUT_TOKENS: 'auto' }).output).toBeNull()
  expect(() => runLimits({ AGENT_MAX_STEPS: '99' })).toThrow()
  expect(() => runLimits({ AGENT_RUN_TIMEOUT_MS: '0' })).toThrow()
  expect(() => runLimits({ AGENT_MAX_OUTPUT_TOKENS: 'NaN' })).toThrow()
  const store = new AppStore()
  const env = await openEnvironment({
    AGENT_RUN_MAX_TOKENS: '10000',
    AGENT_MAX_OUTPUT_TOKENS: '128',
  })
  try {
    store.ensureSession('s', 'scope')
    const run = store.start('s', '执行任务')
    let calls = 0
    const model = new MockLanguageModelV4({
      doStream: async (options) => {
        calls++
        expect(options.maxOutputTokens).toBe(128)
        return {
          stream: simulateReadableStream({
            chunks: [
              {
                type: 'tool-call',
                toolCallId: 'c1',
                toolName: 'update_plan',
                input: '{"items":[]}',
              },
              {
                type: 'finish',
                finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
                usage: {
                  inputTokens: { total: 9998, noCache: 9998, cacheRead: 0, cacheWrite: 0 },
                  outputTokens: { total: 2, text: 2, reasoning: 0 },
                },
              },
            ],
          }),
        }
      },
    })
    const result = await streamChat(store, run, model, env, 64000, () => {})
    expect(result.status).toBe('paused')
    expect(result.message).toContain('Token 预算')
    expect(calls).toBe(1)
    expect((await streamChat(store, store.claim('s'), model, env, 64000, () => {})).status).toBe(
      'paused'
    )
    expect(calls).toBe(1)
  } finally {
    await env.close()
    store.close()
  }
})

it('真实兼容 HTTP 请求按预计输入与剩余 Run 预算限制输出，未知窗口不伪造', async () => {
  const provider = await startWebModel()
  const store = new AppStore()
  try {
    store.ensureSession('wire', 'scope')
    const run = store.start('wire', '普通答复', undefined, 'off', { chatMode: 'chat' })
    const limits = { ...runLimits({}), tokens: 2000 }
    const model = createModel({
      provider: 'compatible',
      model: 'fixture',
      apiKey: 'fixture-only',
      baseURL: provider.url,
    })
    expect(
      (
        await streamChat(
          store,
          run,
          model,
          { tools: {}, policy: {}, close: async () => {} },
          64000,
          () => {},
          undefined,
          { limits }
        )
      ).status
    ).toBe('completed')
    const context = store.usage('wire').context!
    expect(context.windowTokens).toBeNull()
    const wire = provider.body()
    expect(wire.max_tokens ?? wire.max_completion_tokens).toBe(2000 - context.estimatedInputTokens)
    expect(context.maxOutputTokens).toBe(2000 - context.estimatedInputTokens)
    expect(context.maxOutputTokens).toBeLessThan(32768)
  } finally {
    store.close()
    await provider.close()
  }
})

it.each(['tokens', 'steps', 'unknown', 'partial', 'time'] as const)(
  '同一 Run 截断后累计%s边界保存正文且不领取续接，重开后仍不发送',
  async (kind) => {
    const dir = await mkdtemp(join(tmpdir(), 'aw-budget-'))
    const path = join(dir, 'db.sqlite')
    let store = new AppStore(path)
    try {
      store.ensureSession('s', 'scope')
      const run = store.start('s', '长回答', undefined, 'off', { chatMode: 'chat' })
      const limits = {
        ...runLimits({}),
        tokens: kind === 'tokens' ? 2000 : 200000,
        steps: kind === 'steps' ? 1 : 8,
        timeout: kind === 'time' ? 1000 : 180000,
      }
      let calls = 0
      const model = new MockLanguageModelV4({
        doStream: async () => {
          calls++
          if (kind === 'time')
            store.db
              .prepare(
                "UPDATE run_events SET created=created-2000 WHERE run=? AND type='run.started'"
              )
              .run(run.id)
          return {
            stream: simulateReadableStream({
              chunks: [
                { type: 'text-start', id: '1' },
                { type: 'text-delta', id: '1', delta: '真实前半部分' },
                { type: 'text-end', id: '1' },
                {
                  type: 'finish',
                  finishReason: { unified: 'length', raw: 'length' },
                  usage: {
                    inputTokens: {
                      total:
                        kind === 'unknown' || kind === 'partial'
                          ? undefined
                          : kind === 'tokens'
                            ? 1999
                            : 20,
                      noCache: undefined,
                      cacheRead: undefined,
                      cacheWrite: undefined,
                    },
                    outputTokens: {
                      total: kind === 'unknown' ? undefined : 1,
                      text: 1,
                      reasoning: undefined,
                    },
                  },
                },
              ],
            }),
          }
        },
      })
      const env = { tools: {}, policy: {}, close: async () => {} }
      expect(
        (await streamChat(store, run, model, env, 64000, () => {}, undefined, { limits })).status
      ).toBe('paused')
      expect(store.autoContinuationCount(run.id)).toBe(0)
      expect(store.state('s')).toMatchObject({ status: 'paused', truncated: true })
      expect(JSON.stringify(store.sessionMessages('s'))).toContain('真实前半部分')
      expect(store.events('s', run.id).at(-1)?.data).toMatchObject({
        reason: 'length',
        budgetReason: 'budget-' + (kind === 'partial' ? 'unknown' : kind),
      })
      store.close()
      store = new AppStore(path)
      const resumed = store.claim('s')
      expect(resumed.status).toBe('running')
      expect(
        (await streamChat(store, resumed, model, env, 64000, () => {}, undefined, { limits }))
          .status
      ).toBe('paused')
      expect(calls).toBe(1)
    } finally {
      store.close()
      await rm(dir, { recursive: true, force: true })
    }
  }
)

it('明确暂停的人工等待不计入活跃时间；未关闭崩溃区间保守计入', () => {
  const store = new AppStore()
  try {
    const now = Date.now()
    store.ensureSession('clock', 'scope')
    const run = store.start('clock', '测试时间')
    store.db
      .prepare("UPDATE run_events SET created=? WHERE run=? AND type='run.started'")
      .run(now - 10000, run.id)
    store.pause(run)
    store.db
      .prepare("UPDATE run_events SET created=? WHERE run=? AND type='run.paused'")
      .run(now - 9900, run.id)
    store.claim('clock')
    expect(store.runBudget(run.id, now + 50).elapsed).toBeLessThan(200)
    store.ensureSession('crash-clock', 'scope')
    const crashed = store.start('crash-clock', '模拟异常退出时间')
    store.db
      .prepare("UPDATE run_events SET created=? WHERE run=? AND type='run.started'")
      .run(now - 10000, crashed.id)
    store.db.prepare('UPDATE chat_runs SET pid=-1 WHERE id=?').run(crashed.id)
    store.claim('crash-clock')
    expect(store.runBudget(crashed.id, now + 50).elapsed).toBe(10050)
  } finally {
    store.close()
  }
})

it('预算拒绝或请求记录写入失败均不触发 Provider，正常 stop 保留缺失用量', async () => {
  const store = new AppStore()
  const env = { tools: {}, policy: {}, close: async () => {} }
  let calls = 0
  const model = new MockLanguageModelV4({
    doStream: async () => {
      calls++
      return {
        stream: simulateReadableStream({
          chunks: [
            { type: 'text-start', id: '1' },
            { type: 'text-delta', id: '1', delta: '已回答' },
            { type: 'text-end', id: '1' },
            {
              type: 'finish',
              finishReason: { unified: 'stop', raw: 'stop' },
              usage: {
                inputTokens: {
                  total: undefined,
                  noCache: undefined,
                  cacheRead: undefined,
                  cacheWrite: undefined,
                },
                outputTokens: { total: undefined, text: undefined, reasoning: undefined },
              },
            },
          ],
        }),
      }
    },
  })
  try {
    store.ensureSession('refused', 'scope')
    const first = store.start('refused', '输入估算已经超预算', undefined, 'off', {
      chatMode: 'chat',
    })
    expect(
      (
        await streamChat(store, first, model, env, 64000, () => {}, undefined, {
          limits: { ...runLimits({}), tokens: 1 },
        })
      ).status
    ).toBe('paused')
    expect(calls).toBe(0)
    expect(store.modelCalls('refused')).toEqual([])
    store.ensureSession('writefail', 'scope')
    const second = store.start('writefail', '模型记录写入失败')
    store.db.exec(
      "CREATE TRIGGER fail_model_write BEFORE INSERT ON model_calls BEGIN SELECT RAISE(ABORT,'fixture'); END"
    )
    expect((await streamChat(store, second, model, env, 64000, () => {})).status).toBe('paused')
    expect(calls).toBe(0)
    expect(store.modelCalls('writefail')).toEqual([])
    store.db.exec('DROP TRIGGER fail_model_write')
    store.ensureSession('unknown-final', 'scope')
    const third = store.start('unknown-final', '单次合法结束', undefined, 'off', {
      chatMode: 'chat',
    })
    expect((await streamChat(store, third, model, env, 64000, () => {})).status).toBe('completed')
    expect(calls).toBe(1)
    expect(store.modelCalls('unknown-final')[0].usage?.totalTokens).toBeNull()
  } finally {
    store.close()
  }
})

it.each(['timeout', 'cancel'] as const)(
  '实际本地 HTTP 自动续接第二段 %s 中止，不发第三次请求，重开保留安全检查点与计数',
  async (kind) => {
    const dir = await mkdtemp(join(tmpdir(), 'aw-continuation-abort-')),
      path = join(dir, 'run.sqlite')
    let store = new AppStore(path)
    let calls = 0
    const controller = new AbortController()
    let secondClosed = false
    const bodies: string[] = []
    const server = createServer(async (req, res) => {
      let body = ''
      for await (const chunk of req) body += String(chunk)
      bodies.push(body)
      calls++
      res.setHeader('Content-Type', 'text/event-stream')
      const push = (choice: { delta: object; finish_reason: string | null }) =>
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
      push({ delta: { role: 'assistant' }, finish_reason: null })
      if (calls === 1) {
        push({ delta: { content: '已确认首段' }, finish_reason: null })
        push({ delta: {}, finish_reason: 'length' })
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
      } else if (calls === 2) {
        // 真正打开第二次响应并停在未结束的流；计时器或用户信号必须取消 HTTP。
        res.once('close', () => {
          secondClosed = true
        })
        push({ delta: { content: '未确认第二段' }, finish_reason: null })
      } else res.end()
    }).listen(0, '127.0.0.1')
    await once(server, 'listening')
    const model = createModel({
      provider: 'compatible',
      model: 'fixture',
      apiKey: 'fixture-only',
      baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    })
    const env = { tools: {}, policy: {}, close: async () => {} }
    const limits = { ...runLimits({}), timeout: kind === 'timeout' ? 1500 : 10000 }
    try {
      store.ensureSession('abort', 'scope')
      const run = store.start('abort', '长回答', undefined, 'off', { chatMode: 'chat' })
      const streamed: string[] = []
      const result = await streamChat(
        store,
        run,
        model,
        env,
        64000,
        (part) => {
          if (part.type === 'text-delta') {
            streamed.push(part.text)
            if (kind === 'cancel' && part.text.includes('未确认第二段')) controller.abort()
          }
        },
        controller.signal,
        { limits }
      )
      expect(result.status).toBe('paused')
      expect(result.message).toContain(kind === 'timeout' ? '累计运行时间' : '已停止')
      expect(calls).toBe(2)
      expect(streamed.join('')).toContain('已确认首段')
      expect(streamed.join('')).toContain('未确认第二段')
      expect(bodies[1]).toContain('已确认首段')
      expect(store.autoContinuationCount(run.id)).toBe(1)
      expect(store.state('abort')).toMatchObject({ status: 'paused', id: run.id })
      expect(store.activeRow('abort')).toMatchObject({ id: run.id, owner: null, pid: null })
      expect(JSON.stringify(store.sessionMessages('abort'))).toContain('已确认首段')
      // 未正常结束的第二段不伪造成已持久化的答案/已报告用量。
      expect(
        store.modelCalls('abort').map((c) => [c.status, c.usage?.totalTokens ?? null])
      ).toEqual([
        ['completed', 12],
        ['started', null],
      ])
      await expect.poll(() => secondClosed, { timeout: 2000 }).toBe(true)
      const last = store.events('abort', run.id).at(-1)
      expect(last?.type).toBe('run.paused')
      if (kind === 'timeout') expect(last?.data).toMatchObject({ budgetReason: 'budget-time' })
      else
        expect(
          store
            .events('abort', run.id)
            .some(
              (e) =>
                e.type === 'recovery.observed' &&
                (e.data as { cause?: string }).cause === 'cancelled'
            )
        ).toBe(true)
      store.close()
      store = new AppStore(path)
      const resumed = store.claim('abort')
      expect(resumed.id).toBe(run.id)
      expect(store.autoContinuationCount(run.id)).toBe(1)
      expect(
        (await streamChat(store, resumed, model, env, 64000, () => {}, undefined, { limits }))
          .status
      ).toBe('paused')
      await delay(50)
      expect(calls).toBe(2)
      expect(store.activeRow('abort')).toMatchObject({ id: run.id, owner: null, pid: null })
    } finally {
      store.close()
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(dir, { recursive: true, force: true })
    }
  },
  15000
)
