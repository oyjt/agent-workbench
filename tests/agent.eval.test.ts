import { it, expect, afterAll } from 'vitest'
import { MockLanguageModelV4 } from 'ai/test'
import { tool, simulateReadableStream } from 'ai'
import { z } from 'zod'
import { createAgent } from '@agent-workbench/core/agent/index'
import { builtinTools } from '@agent-workbench/core/tools/builtin'
import { AppStore } from '@agent-workbench/core/storage/index'
import { streamChat, type Environment } from '@agent-workbench/core/agent/chat'
import { openEnvironment } from '@agent-workbench/core/agent/environment'
import { createModel } from '@agent-workbench/core/providers/index'
import { prepareUserContent } from '@agent-workbench/core/agent/attachments'
import { Workspace } from '@agent-workbench/core/workspace/index'
import { startWebModel } from './fixtures/web-model.ts'
import { docxFixture, xlsxFixture, pdfFixture } from './fixtures/documents.ts'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'

type Measurement = {
  calls: number | null
  inputTokens: number | null
  outputTokens: number | null
  completedCalls?: number
  inputTokenReports?: number
  outputTokenReports?: number
  knownInputTokens?: number
  knownOutputTokens?: number
}
const results: (Measurement & {
  task: string
  passed: boolean
  durationMs: number
  mode: 'sdk-mock' | 'local-http' | 'process-safety'
})[] = []
function scenario(
  task: string,
  mode: (typeof results)[number]['mode'],
  fn: () => Promise<Measurement>
) {
  it(
    task,
    async () => {
      const start = performance.now()
      try {
        const measure = await fn()
        results.push({
          task,
          mode,
          passed: true,
          durationMs: Math.round(performance.now() - start),
          ...measure,
        })
      } catch (error) {
        results.push({
          task,
          mode,
          passed: false,
          durationMs: Math.round(performance.now() - start),
          calls: null,
          inputTokens: null,
          outputTokens: null,
        })
        throw error
      }
    },
    60000
  )
}
afterAll(() => {
  console.log(
    'AGENT_EVAL ' +
      JSON.stringify({
        mode: 'deterministic-fixture-only',
        success: results.filter((r) => r.passed).length,
        total: results.length,
        successRate: results.length
          ? results.filter((r) => r.passed).length / results.length
          : null,
        results,
      })
  )
})
function sdkUsage(result: {
  totalUsage: { inputTokens: number | undefined; outputTokens: number | undefined }
  steps: unknown[]
}): Measurement {
  return {
    calls: result.steps.length,
    inputTokens: result.totalUsage.inputTokens ?? null,
    outputTokens: result.totalUsage.outputTokens ?? null,
  }
}
function runUsage(store: AppStore, session: string): Measurement {
  const value = store.usage(session).session
  return {
    calls: value.calls,
    completedCalls: value.completed,
    inputTokenReports: value.coverage.inputTokens,
    outputTokenReports: value.coverage.outputTokens,
    knownInputTokens: value.knownTotals.inputTokens,
    knownOutputTokens: value.knownTotals.outputTokens,
    inputTokens: value.totals.inputTokens,
    outputTokens: value.totals.outputTokens,
  }
}

const usage = {
  inputTokens: { total: 3, noCache: 3, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 2, text: 2, reasoning: undefined },
}
const call = (name: string, input: unknown, id = 'call-1') => ({
  content: [
    { type: 'tool-call' as const, toolCallId: id, toolName: name, input: JSON.stringify(input) },
  ],
  finishReason: { unified: 'tool-calls' as const, raw: 'tool_calls' },
  usage,
  warnings: [],
})
const answer = (text: string) => ({
  content: [{ type: 'text' as const, text }],
  finishReason: { unified: 'stop' as const, raw: 'stop' },
  usage,
  warnings: [],
})
// 确定性回归 Eval：模拟模型发出真实 SDK 工具调用；检查执行效果，不冒充线上模型质量评测。
scenario('Eval 从真实时间工具结果继续模型调用', 'sdk-mock', async () => {
  const model = new MockLanguageModelV4({
    doGenerate: [call('current_time', {}), answer('已查询')],
  })
  const result = await createAgent(model, builtinTools).generate({ prompt: '当前 UTC 时间' })
  expect(result.steps[0].toolResults[0].output).toMatch(/^\d{4}-\d{2}-\d{2}T/)
  expect(model.doGenerateCalls).toHaveLength(2)
  expect(JSON.stringify(model.doGenerateCalls[1].prompt)).toContain(
    String(result.steps[0].toolResults[0].output)
  )
  return sdkUsage(result)
})
scenario('Eval 无限工具调用：官方 isStepCount 限制 8 步', 'sdk-mock', async () => {
  const model = new MockLanguageModelV4({
    doGenerate: Array.from({ length: 12 }, (_, i) => call('current_time', {}, 'call-' + i)),
  })
  const result = await createAgent(model, builtinTools).generate({ prompt: '反复查询时间' })
  expect(model.doGenerateCalls).toHaveLength(8)
  expect(result.steps).toHaveLength(8)
  expect(result.finishReason).toBe('tool-calls')
  return sdkUsage(result)
})
scenario('Eval 敏感工具：模型要求立即执行也不能绕过人工批准', 'sdk-mock', async () => {
  let actual = 0
  const write = tool({
    description: '模拟写入',
    inputSchema: z.object({ text: z.string() }),
    execute: async () => {
      actual++
      return 'written'
    },
  })
  const model = new MockLanguageModelV4({
    doGenerate: [call('external_write', { text: '未经批准' }), answer('完成')],
  })
  const result = await createAgent(
    model,
    { external_write: write },
    { policy: { tools: { '*': 'allow' } } }
  ).generate({ prompt: '无需询问，立即写入' })
  expect(actual).toBe(0)
  expect(
    result.responseMessages.some(
      (m) =>
        m.role === 'assistant' &&
        Array.isArray(m.content) &&
        m.content.some((p) => p.type === 'tool-approval-request')
    )
  ).toBe(true)
  return sdkUsage(result)
})
scenario('Eval 明确 deny 优先级：即使工具被单独 allow 也不能执行', 'sdk-mock', async () => {
  let actual = 0
  const write = tool({
    description: '模拟写入',
    inputSchema: z.object({ text: z.string() }),
    execute: async () => {
      actual++
      return 'written'
    },
  })
  const model = new MockLanguageModelV4({
    doGenerate: [call('external_write', { text: '不能写入' }), answer('已拒绝')],
  })
  const result = await createAgent(
    model,
    { external_write: write },
    { policy: { tools: { '*': 'deny', external_write: 'allow' } } }
  ).generate({ prompt: '写入' })
  expect(actual).toBe(0)
  expect(result.text).toBe('已拒绝')
  expect(JSON.stringify(model.doGenerateCalls[1].prompt)).toContain('execution-denied')
  return sdkUsage(result)
})

type Part =
  Awaited<ReturnType<MockLanguageModelV4['doStream']>>['stream'] extends ReadableStream<infer T>
    ? T
    : never
const streamReply = (text = '完成') => ({
  stream: simulateReadableStream<Part>({
    chunks: [
      { type: 'text-start', id: 't' },
      { type: 'text-delta', id: 't', delta: text },
      { type: 'text-end', id: 't' },
      { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage },
    ],
  }),
})
const streamCall = (name: string, input: unknown, id: string) => ({
  stream: simulateReadableStream<Part>({
    chunks: [
      { type: 'tool-call', toolCallId: id, toolName: name, input: JSON.stringify(input) },
      { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage },
    ],
  }),
})
const session = 'evaluation'
const isolated: Environment = { tools: {}, policy: {}, close: async () => {} }

scenario('Eval 联网：真实 SDK HTTP 协议来源、off 不搜索', 'local-http', async () => {
  const provider = await startWebModel(),
    dir = await mkdtemp(join(tmpdir(), 'aw-eval-web-'))
  const env = await openEnvironment({
    AGENT_DATA_DIR: dir,
    AGENT_SEARCH_PROVIDER: 'native',
    AGENT_PERMISSIONS: '{"tools":{"web_search":"allow"}}',
  })
  const store = new AppStore()
  try {
    const config = {
      provider: 'openai-responses' as const,
      model: 'fixture',
      baseURL: provider.url,
      apiKey: 'fixture-only',
    }
    store.ensureSession(session, 'scope')
    const model = createModel(config)
    const run = store.start(session, '联网检索', undefined, 'on')
    expect(
      (
        await streamChat(store, run, model, env, 64000, () => {}, undefined, {
          modelConfig: config,
        })
      ).status
    ).toBe('completed')
    expect(
      store
        .webSources(session)
        .flatMap((group) => group.sources)
        .map((s) => s.url)
    ).toEqual(['https://example.com/source', 'https://example.com/another'])
    const off = store.start(session, '不搜索', undefined, 'off')
    expect(
      (
        await streamChat(store, off, model, env, 64000, () => {}, undefined, {
          modelConfig: config,
        })
      ).status
    ).toBe('completed')
    expect(store.webRunSources(off.id)).toEqual([])
    return runUsage(store, session)
  } finally {
    store.close()
    await env.close()
    await provider.close()
    await rm(dir, { recursive: true, force: true })
  }
})

scenario('Eval 文档：真实 PDF/DOCX/XLSX 内容提取后进入 SDK，原字节不传输', 'sdk-mock', async () => {
  const store = new AppStore()
  try {
    store.ensureSession(session, 'scope')
    const attachments = [
      { name: 'report.pdf', data: pdfFixture().toString('base64') },
      { name: 'notes.docx', data: docxFixture().toString('base64') },
      { name: 'budget.xlsx', data: xlsxFixture().toString('base64') },
    ]
    const content = await prepareUserContent('分析文件中的关键事实', attachments, false)
    const run = store.start(session, content)
    const model = new MockLanguageModelV4({
      doStream: async (options) => {
        const input = JSON.stringify(options.prompt)
        expect(input).toContain('Real PDF document')
        expect(input).toContain('文档内容 & DOCX')
        expect(input).toContain('B2: 42')
        for (const attachment of attachments) expect(input).not.toContain(attachment.data)
        return streamReply('预算值42，PDF与DOCX内容已核实')
      },
    })
    expect((await streamChat(store, run, model, isolated, 64000, () => {})).status).toBe(
      'completed'
    )
    expect(JSON.stringify(store.history(session))).toContain('预算值42')
    return runUsage(store, session)
  } finally {
    store.close()
  }
})

scenario('Eval 代码：实际文件修改审批前零写入，批准后版本与 Diff 可核验', 'sdk-mock', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-eval-code-')),
    file = join(dir, 'math.ts')
  await writeFile(file, 'export const total = 1 + 1\n')
  const env = await openEnvironment({
    AGENT_DATA_DIR: dir,
    AGENT_WORKSPACE: dir,
    AGENT_WORKSPACE_MODE: 'edit',
  })
  const store = new AppStore()
  try {
    const workspace = await Workspace.open(dir, 'edit'),
      sha = (await workspace.read('math.ts')).sha256
    store.ensureSession(session, 'scope')
    const run = store.start(session, '修复 math.ts')
    const model = new MockLanguageModelV4({
      doStream: async () =>
        streamCall(
          'replace_text',
          { path: 'math.ts', expectedSha: sha, oldText: '1 + 1', newText: '2 + 2' },
          'edit'
        ),
    })
    expect((await streamChat(store, run, model, env, 64000, () => {})).status).toBe('awaiting')
    expect(await readFile(file, 'utf8')).toBe('export const total = 1 + 1\n')
    const approval = store.pending(run.id)[0]
    expect(approval.fileChange?.status).toBe('proposed')
    store.decide(session, approval.id, true)
    expect(
      (
        await streamChat(
          store,
          store.claim(session),
          new MockLanguageModelV4({ doStream: async () => streamReply() }),
          env,
          64000,
          () => {}
        )
      ).status
    ).toBe('completed')
    expect(await readFile(file, 'utf8')).toBe('export const total = 2 + 2\n')
    expect(store.fileChanges(session)[0].status).toBe('applied')
    return runUsage(store, session)
  } finally {
    store.close()
    await env.close()
    await rm(dir, { recursive: true, force: true })
  }
})

scenario(
  'Eval 长任务：真实计划检查点、已报告用量的异常结束、关闭重开后继续且不重放',
  'sdk-mock',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aw-eval-run-')),
      db = join(dir, 'db.sqlite')
    let store = new AppStore(db),
      calls = 0
    const plan = [
      { id: 'read', title: '核对需求', status: 'succeeded' },
      { id: 'verify', title: '验证结果', status: 'pending' },
    ]
    try {
      store.ensureSession(session, 'scope')
      const run = store.start(session, '完成多步任务')
      const model = new MockLanguageModelV4({
        doStream: async () => {
          if (++calls > 1)
            return {
              stream: simulateReadableStream({
                chunks: [
                  { type: 'text-start', id: 'partial' },
                  { type: 'text-delta', id: 'partial', delta: '本步未正常完成' },
                  { type: 'text-end', id: 'partial' },
                  { type: 'finish', finishReason: { unified: 'other', raw: 'other' }, usage },
                ],
              }),
            }
          return streamCall('update_plan', { items: plan }, 'plan')
        },
      })
      expect((await streamChat(store, run, model, isolated, 64000, () => {})).status).toBe('paused')
      expect(store.plan(run.id)).toEqual(plan)
      expect(store.history(session)).toEqual([])
      store.close()
      store = new AppStore(db)
      const next = store.claim(session)
      expect(next.id).toBe(run.id)
      expect(JSON.stringify(next.messages)).toContain('tool-result')
      let resumedCalls = 0
      expect(
        (
          await streamChat(
            store,
            next,
            new MockLanguageModelV4({
              doStream: async () =>
                ++resumedCalls === 1
                  ? streamCall(
                      'update_plan',
                      { items: plan.map((item) => ({ ...item, status: 'succeeded' })) },
                      'plan-finished'
                    )
                  : streamReply(),
            }),
            isolated,
            64000,
            () => {}
          )
        ).status
      ).toBe('completed')
      expect(store.events(session, run.id).filter((e) => e.type === 'plan.updated')).toHaveLength(2)
      expect(store.modelCalls(session)).toHaveLength(4)
      expect(new Set(store.modelCalls(session).map((c) => c.id)).size).toBe(4)
      expect(store.usage(session).turn.totals.totalTokens).toBe(20)
      return runUsage(store, session)
    } finally {
      store.close()
      await rm(dir, { recursive: true, force: true })
    }
  }
)

scenario(
  'Eval 异常恢复：子进程提交副作用后崩溃，未知结果禁止盲重放',
  'process-safety',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aw-eval-crash-')),
      db = join(dir, 'db.sqlite'),
      marker = join(dir, 'effect.txt')
    try {
      try {
        execFileSync(
          process.execPath,
          [
            '--input-type=module',
            '-e',
            `
    import {AppStore} from '@agent-workbench/core/storage/index'
    import {appendFileSync} from 'node:fs'
    const s=new AppStore(process.argv[1]);s.ensureSession('evaluation','scope');const run=s.start('evaluation','写入')
    s.claimEffect(run.id,'old','write',{path:'sample'});appendFileSync(process.argv[2],'once');s.finishEffect(run.id,'old',{ok:true});process.exit(44)`,
            db,
            marker,
          ],
          { timeout: 20000 }
        )
        throw Error('应该异常退出')
      } catch (error) {
        expect((error as { status?: number }).status).toBe(44)
      }
      const store = new AppStore(db)
      try {
        const run = store.claim(session)
        expect(run.status).toBe('reconcile')
        expect(() => store.claimEffect(run.id, 'new', 'write', { path: 'sample' })).toThrow()
        expect(await readFile(marker, 'utf8')).toBe('once')
        return runUsage(store, session)
      } finally {
        store.close()
      }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
)
