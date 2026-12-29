import { expect, it } from 'vitest'
import { tool } from 'ai'
import { z } from 'zod'
import { createModel, modelReasoning } from '@agent-workbench/core/providers/index'
import { AppStore } from '@agent-workbench/core/storage/index'
import { streamChat } from '@agent-workbench/core/agent/chat'
import { visibleHistory } from '@agent-workbench/core/storage/history-projection'
import { startWebModel } from './fixtures/web-model.ts'

it('真实兼容 SDK：按声明发送 DeepSeek thinking，普通对话无本地 Agent 工具，截断续写不创建新 Run', async () => {
  const provider = await startWebModel(),
    store = new AppStore()
  const config = {
    provider: 'compatible' as const,
    model: 'mock',
    baseURL: provider.url,
    apiKey: 'fixture-only',
    reasoning: { style: 'deepseek' as const, levels: ['none', 'high', 'max'] as const },
  }
  const actual = {
    ...config,
    reasoning: { style: config.reasoning.style, levels: [...config.reasoning.levels] },
  }
  const model = createModel(actual)
  let executions = 0
  const env = {
    tools: {
      replace_text: tool({
        description: '测试写操作',
        inputSchema: z.object({}),
        execute: () => ++executions,
      }),
    },
    policy: {},
    close: async () => {},
  }
  try {
    expect(() => modelReasoning(actual, 'low')).toThrow(/不支持/)
    store.ensureSession('chat', 'scope')
    const original = store.start('chat', '思考测试 工具', undefined, 'off', {
      chatMode: 'chat',
      reasoning: 'high',
    })
    expect(
      (
        await streamChat(store, original, model, env, 64000, () => {}, undefined, {
          modelConfig: actual,
        })
      ).status
    ).toBe('completed')
    expect(provider.body()).toMatchObject({
      thinking: { type: 'enabled' },
      reasoning_effort: 'high',
    })
    expect(provider.body().tools ?? []).toEqual([])
    expect(executions).toBe(0)
    const reasoning = visibleHistory(store.history('chat'), store.reasoningTimings('chat')).find(
      (entry) => entry.role === 'reasoning'
    )
    expect(reasoning).toMatchObject({ text: '实际 SDK 推理输出', reasoningState: 'done' })
    expect(reasoning?.durationMs).toBeGreaterThanOrEqual(0)
    expect(JSON.stringify(provider.body())).not.toContain('fixture-only')
    const truncated = store.start('chat', '截断测试', undefined, 'off', {
      chatMode: 'chat',
      reasoning: 'none',
    })
    expect(
      (
        await streamChat(store, truncated, model, env, 64000, () => {}, undefined, {
          modelConfig: actual,
        })
      ).status
    ).toBe('paused')
    expect(store.state('chat')).toMatchObject({
      status: 'paused',
      truncated: true,
      id: truncated.id,
    })
    expect(provider.body()).toMatchObject({ thinking: { type: 'disabled' } })
    expect(provider.body()).not.toHaveProperty('reasoning_effort')
    expect(store.sessionMessages('chat').some((m) => JSON.stringify(m).includes('前半部分'))).toBe(
      true
    )
    const resumed = store.claim('chat')
    expect(resumed.id).toBe(truncated.id)
    expect(store.turnOptions(resumed.id)).toEqual({ chatMode: 'chat', reasoning: 'none' })
    expect(
      (
        await streamChat(store, resumed, model, env, 64000, () => {}, undefined, {
          modelConfig: actual,
        })
      ).status
    ).toBe('completed')
    const history = visibleHistory(store.history('chat'))
    expect(
      history.filter((entry) => entry.role === 'user' && entry.text === '截断测试')
    ).toHaveLength(1)
    expect(history.some((entry) => entry.role === 'assistant' && entry.text === '前半部分')).toBe(
      true
    )
    expect(
      history.some((entry) => entry.role === 'assistant' && entry.text === '后半部分已继续')
    ).toBe(true)
    expect(
      history.some((entry) => entry.role === 'user' && entry.text.startsWith('[Workbench 续写]'))
    ).toBe(false)
    expect(executions).toBe(0)
  } finally {
    store.close()
    await provider.close()
  }
}, 30000)

it('已审批工具结果与截断续写：原 Run 只执行一次副作用，继续回答不再注册工具', async () => {
  const provider = await startWebModel(),
    store = new AppStore()
  let effects = 0
  const config = {
    provider: 'compatible' as const,
    model: 'mock',
    baseURL: provider.url,
    apiKey: 'fixture-only',
  }
  const model = createModel(config)
  const env = {
    tools: {
      replace_text: tool({
        description: '测试已批准写入',
        inputSchema: z.object({
          path: z.string(),
          expectedSha: z.string(),
          oldText: z.string(),
          newText: z.string(),
        }),
        execute: () => {
          effects++
          return { ok: true }
        },
      }),
    },
    policy: {},
    close: async () => {},
  }
  try {
    store.ensureSession('agent', 'scope')
    const run = store.start('agent', '工具截断测试')
    expect((await streamChat(store, run, model, env, 64000, () => {})).status).toBe('awaiting')
    expect(effects).toBe(0)
    const approval = store.pending(run.id)[0]
    store.decide('agent', approval.id, true)
    const resumed = store.claim('agent')
    expect((await streamChat(store, resumed, model, env, 64000, () => {})).status).toBe('paused')
    expect(store.state('agent')).toMatchObject({ status: 'paused', truncated: true, id: run.id })
    expect(effects).toBe(1)
    expect(store.pending(run.id)).toHaveLength(0)
    const continued = store.claim('agent')
    expect(store.isContinuation(run.id)).toBe(true)
    expect((await streamChat(store, continued, model, env, 64000, () => {})).status).toBe(
      'completed'
    )
    expect(provider.body().tools ?? []).toEqual([])
    expect(effects).toBe(1)
    expect(store.hasUnknown(run.id)).toBe(false)
    expect(JSON.stringify(provider.messages())).toContain('前半部分')
    expect(JSON.stringify(store.history('agent'))).toContain('后半部分已继续')
  } finally {
    store.close()
    await provider.close()
  }
}, 30000)
