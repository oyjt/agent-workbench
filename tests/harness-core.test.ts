import { once } from 'node:events'
import { describe, it, expect } from 'vitest'
import { MockLanguageModelV4 } from 'ai/test'
import { simulateReadableStream, type ModelMessage, type LanguageModelUsage } from 'ai'
import { AppStore } from '@agent-workbench/core/storage/index'
import { contextChars } from '@agent-workbench/core/agent/context'
import { stableHash } from '@agent-workbench/core/agent/prompt'
import { normalizeUsage, summarizeUsage } from '@agent-workbench/core/agent/metrics'
import {
  compactSession,
  restoreContext,
  inspectContextProjection,
} from '@agent-workbench/core/agent/context-snapshot'
import { streamChat, type Environment } from '@agent-workbench/core/agent/chat'
import { builtinTools } from '@agent-workbench/core/tools/builtin'

const usage = {
  inputTokens: { total: 100, noCache: 20, cacheRead: 70, cacheWrite: 10 },
  outputTokens: { total: 12, text: 10, reasoning: 2 },
}
const stop = { unified: 'stop' as const, raw: 'stop' }
const streamModel = () =>
  new MockLanguageModelV4({
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [
          { type: 'text-start', id: 'text' },
          { type: 'text-delta', id: 'text', delta: '结果已完成' },
          { type: 'text-end', id: 'text' },
          { type: 'finish', finishReason: stop, usage },
        ],
      }),
    }),
  })
const env: Environment = { tools: builtinTools, policy: {}, close: async () => {} }
describe('缓存感知核心', () => {
  it('默认不自动压缩，纯文本决策不能通过截断降低预算', async () => {
    const store = new AppStore()
    try {
      store.ensureSession('safe', 'scope')
      for (let i = 0; i < 8; i++) {
        const run = store.start('safe', '原始约束' + String(i))
        const assistant = { role: 'assistant' as const, content: '关'.repeat(2300) }
        if (i === 7) {
          assistant.content += '定'.repeat(19801 - contextChars([...run.messages, assistant]))
        }
        store.complete(run, [...run.messages, assistant])
      }
      const raw = store.history('safe')
      expect(raw).toHaveLength(16)
      expect(contextChars(raw)).toBe(19801)
      const runs = store.listRuns('safe')
      const before = inspectContextProjection(store, 'safe', 4096, null, true)
      expect(before).toMatchObject({
        committedMessages: 16,
        projectedChars: 19801,
        charBudget: 4096,
        windowTokens: null,
        compaction: 'no-reduction',
      })
      expect(inspectContextProjection(store, 'safe', 4096, null, false)).toMatchObject({
        compaction: 'blocked',
        blockedReason: expect.stringContaining('权限'),
      })
      expect(compactSession(store, 'safe', 4096, 'manual')).toBeNull()
      expect(store.contextSnapshot('safe')).toBeNull()
      expect(store.listRuns('safe')).toEqual(runs)
      expect(store.history('safe')).toEqual(raw)
      const next = store.start('safe', '继续')
      expect(inspectContextProjection(store, 'safe', 4096, null, true)).toMatchObject({
        compaction: 'blocked',
        blockedReason: expect.stringContaining('当前任务'),
      })
      const model = streamModel()
      expect((await streamChat(store, next, model, env, 4096, () => {}, undefined)).status).toBe(
        'paused'
      )
      expect(store.state('safe')).toMatchObject({
        status: 'paused',
        budgetReason: 'budget-context',
      })
      expect(model.doStreamCalls).toHaveLength(0)
      expect(store.history('safe')).toEqual(raw)
      expect(store.usage('safe').compactions).toHaveLength(0)
      expect(store.contextSnapshot('safe')).toBeNull()
    } finally {
      store.close()
    }
  })
  it('压缩归档和快照在同一事务，失败不会留下孤立归档或统计', () => {
    const store = new AppStore()
    try {
      store.ensureSession('atomic', 'scope')
      const run = store.start('atomic', '用户约束')
      store.complete(run, [...run.messages, { role: 'assistant', content: '关键决策' }])
      const raw = store.history('atomic')
      const archive = 'rollback archive'
      const runs = store.listRuns('atomic')
      expect(() =>
        store.saveContextSnapshot(
          'atomic',
          raw,
          raw,
          {
            beforeChars: 20,
            afterChars: 10,
            estimatedBeforeTokens: 10,
            estimatedAfterTokens: 5,
            trigger: 'manual',
          },
          [archive, 'x'.repeat(1_000_001)]
        )
      ).toThrow('上限')
      expect(() => store.readContextArchive('atomic', stableHash(archive))).toThrow('当前会话')
      expect(store.contextSnapshot('atomic')).toBeNull()
      expect(store.usage('atomic').compactions).toHaveLength(0)
      expect(store.listRuns('atomic')).toEqual(runs)
      expect(store.history('atomic')).toEqual(raw)
    } finally {
      store.close()
    }
  })
  it('实际 streaming callback 按模型调用累计，未报字段不伪造', async () => {
    const store = new AppStore()
    try {
      store.ensureSession('s', 'scope')
      const run = store.start('s', '请回复')
      expect((await streamChat(store, run, streamModel(), env, 64_000, () => {})).status).toBe(
        'completed'
      )
      const actual = store.usage('s')
      expect(actual.session.calls).toBe(1)
      expect(actual.session.totals.inputTokens).toBe(100)
      expect(actual.session.totals.cacheReadTokens).toBe(70)
      expect(actual.session.cacheHitRate).toBe(0.7)
      const missing: LanguageModelUsage = {
        inputTokens: undefined,
        outputTokens: undefined,
        totalTokens: undefined,
        inputTokenDetails: {
          cacheReadTokens: undefined,
          cacheWriteTokens: undefined,
          noCacheTokens: undefined,
        },
        outputTokenDetails: { textTokens: undefined, reasoningTokens: undefined },
      }
      const metric = normalizeUsage(missing)
      expect(metric.inputTokens).toBeNull()
      expect(metric.cacheReadTokens).toBeNull()
      const incomplete = summarizeUsage([
        {
          id: 'x',
          run: 'r',
          attempt: 1,
          provider: 'p',
          model: 'm',
          startedAt: 0,
          toolCount: 0,
          status: 'completed',
          usage: metric,
        },
      ])
      expect(incomplete.cacheHitRate).toBeNull()
      expect(incomplete.totals.totalTokens).toBeNull()
    } finally {
      store.close()
    }
  })
  it('手工压缩保留原始历史、跨调用稳定快照、归档会话隔离', () => {
    const store = new AppStore()
    try {
      store.ensureSession('s', 'scope')
      store.ensureSession('other', 'scope')
      const first = store.start('s', '用户约束：不要修改文件')
      const raw: ModelMessage[] = [
        ...first.messages,
        {
          role: 'assistant',
          content: [
            {
              type: 'tool-call',
              toolCallId: 'archive',
              toolName: 'read_file',
              input: { path: 'README.md' },
            },
          ],
        },
        {
          role: 'tool',
          content: [
            {
              type: 'tool-result',
              toolCallId: 'archive',
              toolName: 'read_file',
              output: { type: 'text', value: '较长工作输出'.repeat(4000) },
            },
          ],
        },
        { role: 'assistant', content: '关键决策：先验证，再实施。' },
      ]
      store.complete(first, raw)
      const candidate = inspectContextProjection(store, 's', 4000, 128000, true)
      expect(candidate.compaction).toBe('candidate')
      expect(store.contextSnapshot('s')).toBeNull()
      const result = compactSession(store, 's', 4000, 'manual')
      expect(candidate.candidateChars).toBe(result?.afterChars)
      expect(inspectContextProjection(store, 's', 4000, 128000, true).compaction).toBe(
        'no-reduction'
      )
      expect(result?.afterChars).toBeLessThan(result!.beforeChars)
      expect(store.history('s')).toEqual(raw)
      const snapshot = store.contextSnapshot('s')!
      expect(JSON.stringify(snapshot.messages)).toContain('不要修改文件')
      expect(JSON.stringify(snapshot.messages)).toContain('关键决策：先验证，再实施。')
      expect(restoreContext(store, 's', raw, false)).toEqual(raw)
      expect(() => compactSession(store, 's', 4000, 'manual', false)).toThrow('权限')
      expect(compactSession(store, 's', 4000, 'manual')).toBeNull()
      const next = store.start('s', '继续执行')
      expect(restoreContext(store, 's', next.messages).slice(0, snapshot.messages.length)).toEqual(
        snapshot.messages
      )
      const id = store.archiveContext('s', 'secret test text')
      expect(store.readContextArchive('s', id).text).toContain('secret test text')
      expect(() => store.readContextArchive('other', id)).toThrow('当前会话')
      expect(() => compactSession(store, 's', 4000, 'manual')).toThrow('任务')
    } finally {
      store.close()
    }
  })
})

it('本地真实 HTTP 验证 Anthropic cache_control 与 OpenAI Chat prompt_cache_key，不调用付费模型', async () => {
  const { createServer } = await import('node:http')
  const { createModel } = await import('@agent-workbench/core/providers/index'),
    { createAgent } = await import('@agent-workbench/core/agent/index')
  const requests: Record<string, unknown>[] = []
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    requests.push(JSON.parse(Buffer.concat(chunks).toString()))
    res.setHeader('content-type', 'application/json')
    if (req.url?.endsWith('/messages'))
      res.end(
        JSON.stringify({
          id: 'm',
          type: 'message',
          role: 'assistant',
          model: 'mock',
          content: [{ type: 'text', text: 'ok' }],
          stop_reason: 'end_turn',
          stop_sequence: null,
          usage: {
            input_tokens: 20,
            cache_read_input_tokens: 70,
            cache_creation_input_tokens: 10,
            output_tokens: 4,
          },
        })
      )
    else
      res.end(
        JSON.stringify({
          id: 'mock',
          object: 'chat.completion',
          created: 1,
          model: 'mock',
          choices: [
            { index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' },
          ],
          usage: {
            prompt_tokens: 100,
            completion_tokens: 4,
            total_tokens: 104,
            prompt_tokens_details: { cached_tokens: 70 },
          },
        })
      )
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = (server.address() as import('node:net').AddressInfo).port,
    baseURL = 'http://127.0.0.1:' + port + '/v1'
  try {
    const anthropic = createModel({
      provider: 'anthropic',
      model: 'mock',
      baseURL,
      apiKey: 'dummy',
    })
    const zTool = builtinTools.current_time
    const sections = [
      { id: 'z', order: 2, text: 'Z' },
      { id: 'a', order: 1, text: 'A' },
    ]
    const a = await createAgent(
      anthropic,
      { z: zTool, a: zTool },
      { env: { AGENT_CACHE_MODE: 'auto' }, sections }
    ).generate({ prompt: '第一轮' })
    expect(JSON.stringify(requests[0]?.system)).toContain('cache_control')
    expect(a.usage.inputTokenDetails.cacheReadTokens).toBe(70)
    expect(a.usage.inputTokenDetails.cacheWriteTokens).toBe(10)
    await createAgent(
      anthropic,
      { a: zTool, z: zTool },
      { env: { AGENT_CACHE_MODE: 'auto' }, sections: sections.toReversed() }
    ).generate({
      messages: [
        { role: 'user', content: '第一轮' },
        ...a.responseMessages,
        { role: 'user', content: '第二轮' },
      ],
    })
    expect(requests[1]?.system).toEqual(requests[0]?.system)
    expect(requests[1]?.tools).toEqual(requests[0]?.tools)
    expect(JSON.stringify(requests[1]?.messages)).toContain('第一轮')
    await createAgent(
      createModel({ provider: 'openai', model: 'mock', baseURL, apiKey: 'dummy' }),
      {},
      { env: { AGENT_CACHE_KEY: 'stable' } }
    ).generate({ prompt: 'hi' })
    expect(requests[2]?.prompt_cache_key).toMatch(/^aw-/)
    await createAgent(
      createModel({ provider: 'compatible', model: 'mock', baseURL, apiKey: 'dummy' }),
      {},
      { env: { AGENT_CACHE_KEY: 'stable' } }
    ).generate({ prompt: 'hi' })
    expect(requests[3]?.prompt_cache_key).toBeUndefined()
  } finally {
    server.closeAllConnections()
    await new Promise<void>((r) => server.close(() => r()))
  }
}, 20_000)

it('独立 Node 进程写入压缩快照后退出，重启仍保留历史与约束', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises'),
    { join } = await import('node:path'),
    { tmpdir } = await import('node:os')
  const { execFileSync } = await import('node:child_process')
  const dir = await mkdtemp(join(tmpdir(), 'aw-context-restart-')),
    db = join(dir, 'workbench.sqlite')
  try {
    execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
   import {AppStore} from './packages/core/src/storage/index.ts';
   import {compactSession} from './packages/core/src/agent/context-snapshot.ts';
   const store=new AppStore(process.argv[1]);
   store.ensureSession('restart','scope');
   const run=store.start('restart','用户约束：禁止写入宿主文件');
   store.complete(run,[...run.messages,
   {role:'assistant',content:[{type:'tool-call',toolCallId:'archive',toolName:'read_file',input:{path:'README.md'}}]},
   {role:'tool',content:[{type:'tool-result',toolCallId:'archive',toolName:'read_file',output:{type:'text',value:'旧结果'.repeat(5000)}}]},
   {role:'assistant',content:'关键决策不变'}]);
   compactSession(store,'restart',4000,'manual');
   store.close();
  `,
        db,
      ],
      { timeout: 20_000 }
    )
    const store = new AppStore(db)
    try {
      const snapshot = store.contextSnapshot('restart')!
      expect(JSON.stringify(store.history('restart'))).toContain('旧结果'.repeat(5000))
      expect(JSON.stringify(snapshot.messages)).toContain('禁止写入宿主文件')
      const run = store.start('restart', '继续任务')
      expect(
        restoreContext(store, 'restart', run.messages).slice(0, snapshot.messages.length)
      ).toEqual(snapshot.messages)
      expect(store.usage('restart').compactions).toHaveLength(1)
    } finally {
      store.close()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}, 30_000)
