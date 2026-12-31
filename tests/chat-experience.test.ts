import { expect, it } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { tool } from 'ai'
import { z } from 'zod'
import { createModel, modelReasoning } from '@agent-workbench/core/providers/index'
import { AppStore } from '@agent-workbench/core/storage/index'
import { createArtifact } from '@agent-workbench/core/storage/artifacts'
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
      stream_options: { include_usage: true },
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
    ).toBe('completed')
    expect(store.autoContinuationCount(truncated.id)).toBe(1)
    expect(store.state('chat')).toMatchObject({ status: 'idle' })
    expect(store.turnOptions(truncated.id)).toEqual({ chatMode: 'chat', reasoning: 'none' })
    expect(provider.body()).toMatchObject({
      thinking: { type: 'disabled' },
      stream_options: { include_usage: true },
    })
    expect(provider.body()).not.toHaveProperty('reasoning_effort')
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
    expect((await streamChat(store, resumed, model, env, 64000, () => {})).status).toBe('completed')
    expect(store.autoContinuationCount(run.id)).toBe(1)
    expect(store.pending(run.id)).toHaveLength(0)
    expect(store.isContinuation(run.id)).toBe(true)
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

it('同一 Run 最多续接两次，第三次暂停，手动继续不重置持久化计数', async () => {
  const provider = await startWebModel(),
    store = new AppStore()
  const config = {
    provider: 'compatible' as const,
    model: 'mock',
    baseURL: provider.url,
    apiKey: 'fixture-only',
  }
  const model = createModel(config),
    env = { tools: {}, policy: {}, close: async () => {} }
  try {
    store.ensureSession('triple', 'scope')
    const run = store.start('triple', '连续三次输出上限', undefined, 'off', { chatMode: 'chat' })
    const parts: string[] = []
    const observed: number[] = []
    expect(
      (
        await streamChat(store, run, model, env, 64000, (p) => parts.push(p.type), undefined, {
          onAutoContinuation: (count) => {
            expect(store.state('triple')).toMatchObject({
              status: 'running',
              autoContinuation: { run: run.id, count, max: 2 },
            })
            observed.push(count)
            throw Error('模拟断开 UI，已保存续接不受通知影响')
          },
        })
      ).status
    ).toBe('paused')
    expect(observed).toEqual([1, 2])
    expect(store.autoContinuationCount(run.id)).toBe(2)
    expect(store.modelCalls('triple').filter((c) => c.run === run.id)).toHaveLength(3)
    expect(parts.filter((p) => p === 'start')).toHaveLength(1)
    expect(parts.filter((p) => p === 'finish')).toHaveLength(1)
    expect(store.state('triple')).toMatchObject({
      status: 'paused',
      truncated: true,
      id: run.id,
      reason: 'length',
    })
    expect(store.state('triple').autoContinuation).toBeUndefined()
    const calls = store.events('triple', run.id).filter((e) => e.type === 'run.auto_continued')
    expect(calls.map((c) => (c.data as { count: number }).count)).toEqual([1, 2])
    const claimed = store.claim('triple')
    expect(store.state('triple').autoContinuation).toBeUndefined()
    expect((await streamChat(store, claimed, model, env, 64000, () => {})).status).toBe('completed')
    expect(store.autoContinuationCount(run.id)).toBe(2)
    expect(
      visibleHistory(store.history('triple'))
        .filter((e) => e.role === 'assistant')
        .map((e) => e.text)
    ).toEqual(['正文片段 1', '正文片段 2', '正文片段 3', '正文片段 4'])
  } finally {
    store.close()
    await provider.close()
  }
})
it.each(['无效', '合法'])('真实 SDK length 参数截断%s，未执行意图仅重新生成一次', async (kind) => {
  const provider = await startWebModel(),
    store = new AppStore()
  const config = {
    provider: 'compatible' as const,
    model: 'mock',
    baseURL: provider.url,
    apiKey: 'fixture-only',
  }
  const model = createModel(config)
  let executions = 0
  const env = {
    tools: {
      current_time: tool({
        description: '仅合成计数',
        inputSchema: z.object({ label: z.string() }),
        execute: () => ({ count: ++executions }),
      }),
    },
    policy: {},
    close: async () => {},
  }
  try {
    store.ensureSession('partial', 'scope')
    const run = store.start('partial', '参数截断' + kind, undefined, 'off')
    const result = await streamChat(store, run, model, env, 64000, () => {})
    expect(result.status, result.message).toBe('completed')
    expect(executions).toBe(1)
    expect(store.autoContinuationCount(run.id)).toBe(1)
    const calls = store.modelCalls('partial')
    expect(calls).toHaveLength(3)
    expect(new Set(calls.map((c) => c.id)).size).toBe(3)
    expect(calls.every((c) => c.usage?.totalTokens === 120)).toBe(true)
    expect(
      store.events('partial', run.id).find((e) => e.type === 'run.auto_continued')?.data
    ).toMatchObject({ mode: 'replan' })
    const entries = visibleHistory(store.history('partial'))
    expect(entries.filter((e) => e.role === 'tool' && e.toolName === 'current_time')).toHaveLength(
      1
    )
  } finally {
    store.close()
    await provider.close()
  }
})

it('实际 length 时已有工具审批优先，不自动执行或绕过', async () => {
  const provider = await startWebModel(),
    store = new AppStore()
  const config = {
    provider: 'compatible' as const,
    model: 'mock',
    baseURL: provider.url,
    apiKey: 'fixture-only',
  }
  let executions = 0
  const env = {
    tools: {
      current_time: tool({
        description: '审批计数',
        inputSchema: z.object({ label: z.string() }),
        execute: () => ++executions,
      }),
    },
    policy: { tools: { current_time: 'ask' as const } },
    close: async () => {},
  }
  try {
    store.ensureSession('ask', 'scope')
    const run = store.start('ask', '参数截断审批', undefined, 'off')
    expect((await streamChat(store, run, createModel(config), env, 64000, () => {})).status).toBe(
      'awaiting'
    )
    expect(executions).toBe(0)
    expect(store.pending(run.id)).toHaveLength(1)
    expect(store.autoContinuationCount(run.id)).toBe(0)
  } finally {
    store.close()
    await provider.close()
  }
})
it('真实子进程退出后的同一 Run 保留自动续接计数、所有权及原始输出', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-continuation-crash-')),
    path = join(dir, 'run.sqlite')
  const provider = await startWebModel()
  const moduleUrl = new URL('../packages/core/src/storage/index.ts', import.meta.url).href
  const child = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
 const {AppStore}=await import(${JSON.stringify(moduleUrl)})
 const store=new AppStore(process.argv[1])
 store.ensureSession('crash','scope')
 const run=store.start('crash','截断测试',undefined,'off',{chatMode:'chat'})
 store.attempt(run)
 const prepared=store.prepareLengthContinuation(run,[...run.messages,{role:'assistant',content:'前半部分'}],[],false)
 const next=store.autoContinue(run,prepared)
 if(!next||store.autoContinuationCount(run.id)!==1) process.exit(99)
 let blocked=false
 const other=new AppStore(process.argv[1]);try{other.claim('crash')}catch{blocked=true}finally{other.close()}
 if(!blocked)process.exit(98)
 store.ensureSession('fenced','scope')
 const interrupted=store.start('fenced','未完成末段')
 store.attempt(interrupted)
 store.beginModelCall(interrupted,{callId:'length-call',provider:'fixture',modelId:'fixture',toolCount:1})
 const usage=Object.fromEntries(['inputTokens','outputTokens','cachedInputTokens','cacheReadTokens','cacheWriteTokens','nonCachedInputTokens','reasoningTokens','totalTokens','ttftMs','durationMs','estimatedCostUsd','contextWindowTokens'].map(k=>[k,null]))
 store.finishModelCall(interrupted,'length-call',usage,'length')
 // 在最终安全检查点/续接事件前真实退出；即使没有执行副作用也不能重新执行不确定请求。
 process.exit(37)
 `,
      path,
    ],
    { encoding: 'utf8', timeout: 10000 }
  )
  const store = new AppStore(path)
  try {
    expect(child.status, child.stderr).toBe(37)
    expect(store.claim('fenced').status).toBe('reconcile')
    expect(store.autoContinuationCount(store.activeRow('fenced')!.id as string)).toBe(0)
    const run = store.claim('crash')
    expect(store.autoContinuationCount(run.id)).toBe(1)
    expect(
      (
        await streamChat(
          store,
          run,
          createModel({
            provider: 'compatible',
            model: 'mock',
            baseURL: provider.url,
            apiKey: 'fixture-only',
          }),
          { tools: {}, policy: {}, close: async () => {} },
          64000,
          () => {}
        )
      ).status
    ).toBe('completed')
    expect(store.autoContinuationCount(run.id)).toBe(1)
    expect(
      visibleHistory(store.history('crash'))
        .filter((e) => e.role === 'assistant')
        .map((e) => e.text)
    ).toEqual(['前半部分', '后半部分已继续'])
  } finally {
    store.close()
    await provider.close()
    await rm(dir, { recursive: true, force: true })
  }
})
it('已有不完整 length 检查点不可经人工恢复执行未配对工具', () => {
  const store = new AppStore()
  try {
    store.ensureSession('unsafe', 'scope')
    const run = store.start('unsafe', '未配对工具')
    store.pause(run, 'length', [
      ...run.messages,
      {
        role: 'assistant',
        content: [
          { type: 'tool-call', toolCallId: 'partial', toolName: 'current_time', input: {} },
        ],
      },
    ])
    expect(store.claim('unsafe').status).toBe('reconcile')
    expect(store.autoContinuationCount(run.id)).toBe(0)
  } finally {
    store.close()
  }
})

it.each([false, true])('回答续接正常 stop 仍核验未完成工作（客观验收：%s）', async (configured) => {
  const provider = await startWebModel(),
    store = new AppStore()
  try {
    store.ensureSession('unfinished', 'scope')
    const run = store.start('unfinished', '截断测试', undefined, 'off')
    store.updatePlan(run.id, [{ id: 'pending', title: '必须完成的工作', status: 'pending' }])
    if (configured)
      store.declareVerification(run.id, [
        { id: 'accept', title: '应有文件', kind: 'file_exists', path: 'missing.txt' },
      ])
    const model = createModel({
      provider: 'compatible',
      model: 'fixture',
      baseURL: provider.url,
      apiKey: 'fixture-only',
    })
    const result = await streamChat(
      store,
      run,
      model,
      { tools: {}, policy: {}, close: async () => {} },
      64000,
      () => {}
    )
    expect(result.status, result.message).toBe('paused')
    expect(store.autoContinuationCount(run.id)).toBe(1)
    expect(
      store.events('unfinished', run.id).find((e) => e.type === 'run.paused')?.data
    ).toMatchObject({ reason: configured ? 'verification' : 'continuation-review' })
    expect(store.events('unfinished', run.id).some((e) => e.type === 'run.completed')).toBe(false)
  } finally {
    store.close()
    await provider.close()
  }
})

it.each(['不返回流式用量', '仅报告输入用量', '拒绝流式用量参数'])(
  '真实兼容 HTTP %s：请求用量但安全暂停且不降级重试',
  async (kind) => {
    const provider = await startWebModel(),
      store = new AppStore()
    const model = createModel({
      provider: 'compatible',
      model: 'mock',
      baseURL: provider.url,
      apiKey: 'fixture-only',
    })
    const env = { tools: {}, policy: {}, close: async () => {} }
    try {
      store.ensureSession('usage-boundary', 'scope')
      const run = store.start('usage-boundary', '截断测试 ' + kind, undefined, 'off', {
        chatMode: 'chat',
      })
      const result = await streamChat(store, run, model, env, 64000, () => {})
      expect(result.status).toBe('paused')
      expect(provider.body()).toMatchObject({ stream_options: { include_usage: true } })
      expect(provider.requestCount()).toBe(1)
      expect(store.autoContinuationCount(run.id)).toBe(0)
      expect(store.modelCalls('usage-boundary')).toHaveLength(1)
      expect(store.usage('usage-boundary').turn.totals.totalTokens).toBeNull()
      if (kind !== '拒绝流式用量参数') {
        expect(store.state('usage-boundary')).toMatchObject({
          reason: 'length',
          budgetReason: 'budget-unknown',
        })
        expect(JSON.stringify(store.sessionMessages('usage-boundary'))).toContain('前半部分')
        if (kind === '仅报告输入用量') {
          expect(store.modelCalls('usage-boundary')[0].usage).toMatchObject({
            inputTokens: 100,
            outputTokens: null,
            totalTokens: null,
          })
        }
      }
    } finally {
      store.close()
      await provider.close()
    }
  }
)

it('真实 HTTP 慢首包、工具参数分片及仅推理：诊断不混淆声明、请求与执行', async () => {
  const provider = await startWebModel(),
    store = new AppStore()
  const model = createModel({
    provider: 'compatible',
    model: 'fixture',
    baseURL: provider.url,
    apiKey: 'fixture-only',
  })
  const seen: string[] = []
  let executes = 0
  const env = {
    tools: {
      current_time: tool({
        description: '只读合成工具',
        inputSchema: z.object({ label: z.string() }),
        execute: ({ label }) => {
          expect(label).toBe('fixture-fragment')
          executes++
          seen.push('execute')
          return { ok: true }
        },
      }),
    },
    policy: {},
    close: async () => {},
  }
  try {
    store.ensureSession('diagnostic', 'scope')
    const run = store.start('diagnostic', '参数分片验证', undefined, 'off')
    expect((await streamChat(store, run, model, env, 64000, (p) => seen.push(p.type))).status).toBe(
      'completed'
    )
    expect(executes).toBe(1)
    expect(seen.indexOf('tool-input-start')).toBeGreaterThanOrEqual(0)
    expect(seen.filter((p) => p === 'tool-input-delta').length).toBeGreaterThanOrEqual(2)
    expect(seen.indexOf('execute')).toBeGreaterThan(seen.lastIndexOf('tool-input-delta'))
    const events = store.events('diagnostic', run.id)
    const calls = events.filter((e) => e.type === 'model.finished')
    expect(calls).toHaveLength(2)
    expect(events.find((e) => e.type === 'model.started')?.data).toMatchObject({
      declaredToolCount: expect.any(Number),
      declaredTools: expect.arrayContaining(['current_time']),
    })
    expect(calls[0].data).toMatchObject({
      firstEventMs: expect.any(Number),
      firstTextMs: null,
      requestedToolCount: 1,
      providerToolCount: 0,
      invalidToolCount: 0,
      finishReason: 'tool-calls',
    })
    expect(Number((calls[0].data as { firstEventMs: number }).firstEventMs)).toBeGreaterThanOrEqual(
      30
    )
    expect(calls[1].data).toMatchObject({
      firstTextMs: expect.any(Number),
      requestedToolCount: 0,
      finishReason: 'stop',
    })
    expect(JSON.stringify(calls)).not.toContain('fixture-fragment')
    expect(store.modelCalls('diagnostic')).toHaveLength(2)
    store.ensureSession('reasoning-only', 'scope')
    const second = store.start('reasoning-only', '仅推理验证', undefined, 'off', {
      chatMode: 'chat',
    })
    const parts: string[] = []
    expect(
      (await streamChat(store, second, model, env, 64000, (p) => parts.push(p.type))).status
    ).toBe('paused')
    expect(parts).toContain('reasoning-delta')
    expect(parts).not.toContain('text-delta')
    const finished = store
      .events('reasoning-only', second.id)
      .find((e) => e.type === 'model.finished')
    expect(finished?.data).toMatchObject({
      firstEventMs: expect.any(Number),
      firstTextMs: null,
      requestedToolCount: 0,
      finishReason: 'stop',
    })
    expect(
      store.events('reasoning-only', second.id).find((e) => e.type === 'model.started')?.data
    ).toMatchObject({ declaredToolCount: 0, declaredTools: [] })
  } finally {
    store.close()
    await provider.close()
  }
})

it('真实 HTTP 空/空白/仅推理 stop 不能使 Chat 或 Agent 完成，也不自动补发请求', async () => {
  const provider = await startWebModel(),
    store = new AppStore()
  try {
    const config = {
      provider: 'compatible' as const,
      model: 'mock',
      baseURL: provider.url,
      apiKey: 'fixture-only',
    }
    const env = { tools: {}, policy: {}, close: async () => {} }
    for (const mode of ['chat', 'agent'] as const) {
      for (const [index, text] of ['空输出验证', '空白输出验证', '仅推理验证'].entries()) {
        const session = mode + index
        store.ensureSession(session, 'scope')
        const prior = store.start(session, '正常回答', undefined, 'off', { chatMode: mode })
        expect(
          (await streamChat(store, prior, createModel(config), env, 64000, () => {})).status
        ).toBe('completed')
        const count = provider.requestCount()
        const run = store.start(session, text, undefined, 'off', { chatMode: mode })
        expect(
          (await streamChat(store, run, createModel(config), env, 64000, () => {})).status
        ).toBe('paused')
        expect(provider.requestCount()).toBe(count + 1)
        expect(store.state(session)).toMatchObject({ status: 'paused', reason: 'model_output' })
        expect(store.events(session, run.id).some((e) => e.type === 'run.completed')).toBe(false)
      }
    }
  } finally {
    store.close()
    await provider.close()
  }
})

it.each(['', ' 无文字交付'])('明确网页任务实际审批交付 HTML：%s', async (suffix) => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-delivery-')),
    path = join(dir, 'run.sqlite')
  const provider = await startWebModel()
  let store = new AppStore(path)
  try {
    store.ensureSession('delivery', 'scope')
    const run = store.start('delivery', '实现一个小米汽车展示网页' + suffix, undefined, 'off')
    const config = {
      provider: 'compatible' as const,
      model: 'mock',
      baseURL: provider.url,
      apiKey: 'fixture-only',
    }
    const env = { tools: {}, policy: {}, close: async () => {} }
    const phases: string[] = []
    const result = await streamChat(
      store,
      run,
      createModel(config),
      env,
      64000,
      () => {},
      undefined,
      { onActivity: (a) => phases.push(a.phase) }
    )
    expect(result.status, result.message).toBe('awaiting')
    expect(
      store.events('delivery', run.id).filter((e) => e.type === 'run.completion_repair')
    ).toHaveLength(1)
    expect(phases).toContain('repair')
    expect(store.state('delivery').completionRepair).toEqual({ run: run.id, count: 1, max: 1 })
    expect(
      store.events('delivery', run.id).find((e) => e.type === 'run.delivery_checked')?.data
    ).toMatchObject({ category: 'webpage', outcome: 'missing' })
    expect(store.db.prepare('SELECT count(*) AS n FROM artifacts').get()?.n).toBe(0)
    const approvals = store.pending(run.id)
    expect(approvals).toHaveLength(1)
    expect(approvals[0].tool).toBe('artifact_create')
    const other = new AppStore(path)
    try {
      expect(other.claim('delivery').status).toBe('awaiting')
    } finally {
      other.close()
    }
    store.close()
    store = new AppStore(path)
    store.decide('delivery', approvals[0].id, true)
    const resumed = store.claim('delivery')
    expect(resumed.id).toBe(run.id)
    const complete = await streamChat(store, resumed, createModel(config), env, 64000, () => {})
    expect(complete.status, complete.message).toBe('completed')
    if (suffix)
      expect(
        visibleHistory(store.history('delivery')).filter((entry) => entry.role === 'assistant')
      ).toHaveLength(0)
    expect(store.listRuns('delivery')[0]).toMatchObject({
      id: run.id,
      status: 'completed',
      delivery: { category: 'webpage', outcome: 'verified', kind: 'artifact' },
    })
    const artifact = store.db
      .prepare('SELECT id,origin_run,name,content,version FROM artifacts WHERE session=?')
      .get('delivery')
    expect(artifact).toMatchObject({ origin_run: run.id, name: 'xiaomi-demo.html', version: 1 })
    expect(String(artifact?.content)).toContain('<h1>小米汽车展示</h1>')
    expect(
      store.events('delivery', run.id).filter((e) => e.type === 'run.completion_repair')
    ).toHaveLength(1)
    expect(
      store
        .events('delivery', run.id)
        .filter((e) => e.type === 'run.delivery_checked')
        .at(-1)?.data
    ).toMatchObject({ outcome: 'verified', kind: 'artifact', artifactId: artifact?.id })
    expect(
      store.db
        .prepare(
          "SELECT count(*) AS n FROM effects WHERE run=? AND tool='artifact_create' AND status='done'"
        )
        .get(run.id)?.n
    ).toBe(1)
  } finally {
    store.close()
    await provider.close()
    await rm(dir, { recursive: true, force: true })
  }
})
it.each([
  { text: '实现一个小米汽车展示网页 补救失败', reason: 'delivery-missing', calls: 2, repair: 1 },
  { text: '只需要生成一个 HTML 文件', reason: 'delivery-missing', calls: 2, repair: 1 },
  { text: '帮我写一份 PDF 文件', reason: 'delivery-missing', calls: 2, repair: 1 },
  { text: '帮我写一个 HTML 文件', reason: 'delivery-missing', calls: 2, repair: 1 },
  {
    text: '实现一个小米汽车展示网页',
    reason: 'delivery-blocked',
    calls: 1,
    repair: 0,
    denied: true,
  },
  { text: '实现一个小米汽车展示网页', reason: 'budget-steps', calls: 1, repair: 0, limited: true },
])('缺少交付不伪装完成：$reason', async (entry) => {
  const provider = await startWebModel(),
    store = new AppStore()
  try {
    store.ensureSession('missing', 'scope')
    if (entry.repair) {
      const prior = store.start('missing', '旧轮次')
      createArtifact(store, prior, {
        name: 'old.html',
        content: '<main><h1>旧轮次文件</h1></main>',
      })
      store.complete(prior, [...prior.messages, { role: 'assistant', content: '旧文件' }])
    }
    const run = store.start('missing', entry.text, undefined, 'off')
    const env = {
      tools: {},
      policy: entry.denied
        ? { tools: { artifact_create: 'deny' as const, artifact_update: 'deny' as const } }
        : {},
      close: async () => {},
    }
    const model = createModel({
      provider: 'compatible',
      model: 'mock',
      baseURL: provider.url,
      apiKey: 'fixture-only',
    })
    const limits = entry.limited
      ? { steps: 1, tokens: 200000, timeout: 180000, output: 32768 }
      : undefined
    const result = await streamChat(store, run, model, env, 64000, () => {}, undefined, { limits })
    expect(result.status, result.message).toBe('paused')
    expect(store.state('missing')).toMatchObject({
      status: 'paused',
      reason: entry.reason,
      id: run.id,
    })
    expect(store.modelCalls('missing')).toHaveLength(entry.calls)
    expect(
      store.events('missing', run.id).filter((e) => e.type === 'run.completion_repair')
    ).toHaveLength(entry.repair)
    expect(store.events('missing', run.id).some((e) => e.type === 'run.completed')).toBe(false)
    if (entry.repair) {
      const resumed = store.claim('missing')
      expect((await streamChat(store, resumed, model, env, 64000, () => {})).status).toBe('paused')
      expect(
        store.events('missing', run.id).filter((e) => e.type === 'run.completion_repair')
      ).toHaveLength(1)
    }
  } finally {
    store.close()
    await provider.close()
  }
})
it.each([
  { text: '实现一个小米汽车展示网页', chatMode: 'chat' as const },
  { text: '生成一个小米汽车展示网页的 HTML 源码', chatMode: 'agent' as const },
  { text: '请生成一个 HTML 网页的代码示例', chatMode: 'agent' as const },
  { text: '如何实现一个小米汽车展示网页？', chatMode: 'agent' as const },
  { text: '小米汽车有什么特点？', chatMode: 'agent' as const },
  { text: '生成 Markdown 文本', chatMode: 'agent' as const },
  { text: '只输出 HTML 源码', chatMode: 'agent' as const },
  { text: '帮我写一份 PDF 文件的实现方案', chatMode: 'agent' as const },
  { text: '帮我写如何生成 HTML 文件', chatMode: 'agent' as const },
  { text: '只需要生成一个 HTML 文件，不要使用工具', chatMode: 'agent' as const },
  { text: '实现一个小米汽车展示网页，不要使用工具，只在对话里回答', chatMode: 'agent' as const },
])('普通文本请求不强制交付：$text ($chatMode)', async (entry) => {
  const provider = await startWebModel(),
    store = new AppStore()
  try {
    store.ensureSession('text', 'scope')
    const run = store.start('text', entry.text, undefined, 'off', { chatMode: entry.chatMode })
    expect(store.deliveryRequirement(run)).toBeUndefined()
    const result = await streamChat(
      store,
      run,
      createModel({
        provider: 'compatible',
        model: 'mock',
        baseURL: provider.url,
        apiKey: 'fixture-only',
      }),
      { tools: {}, policy: {}, close: async () => {} },
      64000,
      () => {}
    )
    expect(result.status, result.message).toBe('completed')
    expect(store.modelCalls('text')).toHaveLength(1)
  } finally {
    store.close()
    await provider.close()
  }
})

it.each([
  { suffix: '', expected: '<script>', blankReference: false },
  { suffix: ' 空白引用', expected: 'href="demo.css"', blankReference: true },
])('实际审批的无效 HTML 不是网页交付，已有确定效果不再自动补救：$expected', async (entry) => {
  const store = new AppStore(),
    provider = await startWebModel()
  try {
    store.ensureSession('bad-html', 'scope')
    if (entry.blankReference) {
      const prior = store.start('bad-html', '旧轮次')
      createArtifact(store, prior, { name: 'demo.css', content: '   \n' })
      store.complete(prior, [...prior.messages, { role: 'assistant', content: '空白样式文件' }])
    }
    const run = store.start(
      'bad-html',
      '实现一个小米汽车展示网页 直接无效网页' + entry.suffix,
      undefined,
      'off'
    )
    const env = { tools: {}, policy: {}, close: async () => {} }
    const model = createModel({
      provider: 'compatible',
      model: 'mock',
      baseURL: provider.url,
      apiKey: 'fixture-only',
    })
    expect((await streamChat(store, run, model, env, 64000, () => {})).status).toBe('awaiting')
    store.decide('bad-html', store.pending(run.id)[0].id, true)
    const result = await streamChat(store, store.claim('bad-html'), model, env, 64000, () => {})
    expect(result.status, result.message).toBe('paused')
    expect(store.state('bad-html')).toMatchObject({ reason: 'delivery-missing' })
    expect(
      store.db
        .prepare(
          "SELECT count(*) AS n FROM effects WHERE run=? AND status='done' AND tool='artifact_create'"
        )
        .get(run.id)?.n
    ).toBe(1)
    expect(
      store.db.prepare('SELECT content FROM artifacts WHERE origin_run=?').get(run.id)?.content
    ).toContain(entry.expected)
    expect(store.events('bad-html', run.id).some((e) => e.type === 'run.completion_repair')).toBe(
      false
    )
    expect(store.events('bad-html', run.id).some((e) => e.type === 'run.completed')).toBe(false)
  } finally {
    store.close()
    await provider.close()
  }
})

it.each(['model_context_window_exceeded', 'max_tokens', 'sensitive-fixture-unregistered-code'])(
  '真实 Anthropic SSE 结束码 %s：区别上下文与输出截断，未知原文不落库',
  async (raw) => {
    let calls = 0
    const server = createServer(async (req, res) => {
      for await (const _ of req) {
        /* 消费实际 SDK 请求 */
      }
      calls++
      const stop = calls === 1 ? raw : 'end_turn'
      const frames = [
        {
          type: 'message_start',
          message: {
            id: 'msg-' + calls,
            model: 'claude-fixture',
            role: 'assistant',
            usage: { input_tokens: 20 },
            stop_reason: null,
            content: [],
          },
        },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: '合成正文' + calls },
        },
        { type: 'content_block_stop', index: 0 },
        {
          type: 'message_delta',
          delta: { stop_reason: stop, stop_sequence: null },
          usage: { output_tokens: 8 },
        },
        { type: 'message_stop' },
      ]
      res
        .writeHead(200, { 'content-type': 'text/event-stream' })
        .end(
          frames
            .map((frame) => 'event: ' + frame.type + '\ndata: ' + JSON.stringify(frame) + '\n\n')
            .join('')
        )
    }).listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('本地测试服务启动失败')
    const dir = await mkdtemp(join(tmpdir(), 'aw-finish-')),
      db = join(dir, 'fixture.sqlite')
    let store = new AppStore(db)
    try {
      const model = createModel({
          provider: 'anthropic',
          model: 'claude-fixture',
          baseURL: 'http://127.0.0.1:' + address.port + '/v1',
          apiKey: 'fixture-only',
        }),
        env = { tools: {}, policy: {}, close: async () => {} }
      store.ensureSession('s', 'scope')
      const run = store.start('s', '普通问答', undefined, 'off', { chatMode: 'chat' })
      const result = await streamChat(store, run, model, env, 64000, () => {})
      const modelEvents = () => store.events('s', run.id).filter((e) => e.type === 'model.finished')
      const unknown = raw === 'sensitive-fixture-unregistered-code'
      expect(modelEvents()[0]?.data).toMatchObject({
        finishReason: unknown ? 'other' : 'length',
        providerFinishReason: unknown ? 'unrecognized' : raw,
      })
      expect(JSON.stringify(store.events('s', run.id))).not.toContain(
        'sensitive-fixture-unregistered-code'
      )
      if (raw === 'max_tokens') {
        expect(result.status).toBe('completed')
        expect(calls).toBe(2)
        expect(store.autoContinuationCount(run.id)).toBe(1)
        expect(modelEvents()[1]?.data).toMatchObject({
          finishReason: 'stop',
          providerFinishReason: 'end_turn',
        })
      } else {
        expect(result.status).toBe('paused')
        expect(calls).toBe(1)
        expect(store.autoContinuationCount(run.id)).toBe(0)
        if (!unknown) {
          expect(store.state('s')).toMatchObject({
            status: 'paused',
            truncated: true,
            budgetReason: 'budget-context',
          })
          store.close()
          store = new AppStore(db)
          expect(modelEvents()[0]?.data).toMatchObject({
            providerFinishReason: 'model_context_window_exceeded',
          })
          const resumed = store.claim('s')
          expect(resumed.id).toBe(run.id)
          expect(store.continuationMode(run.id)).toBe('answer')
          expect(JSON.stringify(resumed.messages)).toContain('合成正文1')
          expect((await streamChat(store, resumed, model, env, 64000, () => {})).status).toBe(
            'completed'
          )
          expect(calls).toBe(2)
          expect(store.autoContinuationCount(run.id)).toBe(0)
        }
      }
    } finally {
      store.close()
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(dir, { recursive: true, force: true })
    }
  }
)
