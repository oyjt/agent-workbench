import { describe, it, expect } from 'vitest'
import { tool, simulateReadableStream } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { z } from 'zod'
import { fileURLToPath } from 'node:url'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { ExtensionRegistry, loadExtensions } from '@agent-workbench/core/extensions/index'
import { openEnvironment } from '@agent-workbench/core/agent/environment'
import { discoveryTools } from '@agent-workbench/core/agent/deferred'
import { AppStore } from '@agent-workbench/core/storage/index'
import { contextForTurn, streamChat, type Environment } from '@agent-workbench/core/agent/chat'
import { builtinTools } from '@agent-workbench/core/tools/builtin'
import { createAgent } from '@agent-workbench/core/agent/index'
const fixture = fileURLToPath(new URL('./fixtures/local-extension.ts', import.meta.url))
const usage = {
  inputTokens: { total: 20, noCache: 20, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 4, text: 4, reasoning: undefined },
}
const done = { unified: 'stop' as const, raw: 'stop' }
const normal = () =>
  new MockLanguageModelV4({
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [
          { type: 'text-start', id: 't' },
          { type: 'text-delta', id: 't', delta: 'OK' },
          { type: 'text-end', id: 't' },
          { type: 'finish', finishReason: done, usage },
        ],
      }),
    }),
  })
describe('可信扩展与 SDK 工具发现', () => {
  it('未授权加载拒绝，显式本地路径可注册工具、命令、提示词、上下文与 UI', async () => {
    await expect(loadExtensions({ AGENT_EXTENSIONS: JSON.stringify([fixture]) })).rejects.toThrow(
      '宿主'
    )
    const r = await loadExtensions({
      AGENT_EXTENSIONS: JSON.stringify([fixture]),
      AGENT_TRUST_LOCAL_EXTENSIONS: '1',
    })
    expect(Object.keys(r.tools)).toEqual(['example_echo'])
    expect(await r.commands.get('echo')?.('hello', { session: 's' })).toBe('hello')
    expect(r.prompts).toHaveLength(1)
    expect(await r.collectContext('s')).toHaveLength(1)
    expect(r.ui).toHaveLength(1)
    await expect(r.add({ id: 'other', setup() {} }, 'x')).rejects.toThrow('关闭')
    const collision = new ExtensionRegistry()
    await expect(
      collision.add(
        {
          id: 'bad',
          setup(api) {
            api.registerTool('current_time', builtinTools.current_time)
          },
        },
        'x'
      )
    ).rejects.toThrow('冲突')
  })
  it('official toolSearch 实际发现下一步，敏感工具需审批，deny 不进入发现目录', async () => {
    let effect = 0
    const tools = {
      mcp_docs_find: tool({
        description: '搜索文档 docs',
        inputSchema: z.object({ query: z.string() }),
        execute: async () => {
          effect++
          return 'found'
        },
      }),
      mcp_docs_secret: tool({
        description: '搜索秘密 docs',
        inputSchema: z.object({ query: z.string() }),
        execute: async () => {
          effect++
          return 'secret'
        },
      }),
    }
    const policy = { tools: { mcp_docs_secret: 'deny' as const } }
    const discovery = discoveryTools(tools, policy, { AGENT_DEFER_THRESHOLD: '1' })
    const model = new MockLanguageModelV4({
      doGenerate: [
        {
          content: [
            {
              type: 'tool-call',
              toolCallId: 'find',
              toolName: 'search_tools',
              input: '{"query":"docs"}',
            },
          ],
          finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
          usage,
          warnings: [],
        },
        {
          content: [
            {
              type: 'tool-call',
              toolCallId: 'exec',
              toolName: 'mcp_docs_find',
              input: '{"query":"test"}',
            },
          ],
          finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
          usage,
          warnings: [],
        },
      ],
    })
    const result = await createAgent(model, discovery.tools, {
      policy,
      activeTools: discovery.active,
    }).generate({ prompt: '查找文档' })
    expect(model.doGenerateCalls[0].tools?.map((t) => t.name)).toEqual(['search_tools'])
    expect(model.doGenerateCalls[1].tools?.map((t) => t.name)).toContain('mcp_docs_find')
    expect(JSON.stringify(model.doGenerateCalls[1].tools)).not.toContain('mcp_docs_secret')
    expect(effect).toBe(0)
    expect(
      result.responseMessages.some((m) => JSON.stringify(m).includes('tool-approval-request'))
    ).toBe(true)
  })
  it('真实多轮上下文只追加变化，hooks 触发，放弃不提前更新持久 snapshot', async () => {
    const registry = new ExtensionRegistry()
    let value = 'A',
      started = 0,
      ended = 0
    await registry.add(
      {
        id: 'ctx',
        setup(api) {
          api.addContext('fact', () => value)
          api.on('run:start', () => {
            started++
          })
          api.on('run:end', () => {
            ended++
          })
        },
      },
      'local'
    )
    registry.seal()
    const base = await openEnvironment({})
    const env: Environment = { ...base, harness: { ...base.harness, extensions: registry } }
    const store = new AppStore()
    try {
      store.ensureSession('s', 'scope')
      let run = store.start('s', 'first', await contextForTurn(store, 's', env))
      expect(run.messages.length).toBe(2)
      await streamChat(store, run, normal(), env, 64000, () => {})
      const old = store.contextHash('s')
      const same = await contextForTurn(store, 's', env)
      expect(same?.message).toBeUndefined()
      value = 'B'
      run = store.start('s', 'second', await contextForTurn(store, 's', env))
      expect(JSON.stringify(run.messages)).toContain('B')
      store.pause(run)
      store.abandon('s')
      expect(store.contextHash('s')).toBe(old)
      expect(started).toBe(1)
      expect(ended).toBe(1)
    } finally {
      store.close()
      await base.close()
    }
  })
})

it('运行结束通知是有界旁路；真实 SDK finish 只在权威完成提交之后发出', async () => {
  const registry = new ExtensionRegistry()
  const entered = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>(),
    stopped = Promise.withResolvers<void>()
  let later = 0
  await registry.add(
    {
      id: 'end-gate',
      setup(api) {
        api.on('run:end', async (event) => {
          event.signal?.addEventListener('abort', () => stopped.resolve(), { once: true })
          entered.resolve()
          await release.promise
        })
        api.on('run:end', () => {
          later++
        })
      },
    },
    'local'
  )
  registry.seal()
  const base = await openEnvironment({ AGENT_WORKSPACE_MODE: 'off' })
  const env: Environment = { ...base, harness: { ...base.harness, extensions: registry } }
  const store = new AppStore(':memory:')
  const timeout = Symbol('timeout')
  try {
    store.ensureSession('settle', 'scope')
    const run = store.start('settle', '普通问答', undefined, 'off', { chatMode: 'chat' })
    const terminal: string[] = []
    const model = normal()
    const pending = streamChat(store, run, model, env, 64000, (part) => {
      if (part.type === 'finish') terminal.push(store.listRuns('settle')[0].status)
    })
    await entered.promise
    const result = await Promise.race([
      pending,
      new Promise<typeof timeout>((resolve) => setTimeout(() => resolve(timeout), 1500)),
    ])
    expect(result).toMatchObject({ status: 'completed' })
    expect(terminal).toEqual(['completed'])
    expect(store.state('settle').status).toBe('idle')
    expect(model.doStreamCalls).toHaveLength(1)
    // 等待边界只阻止后续通知，不承诺强杀已经启动的宿主 JS。
    await stopped.promise
    release.resolve()
    await new Promise((resolve) => setImmediate(resolve))
    expect(later).toBe(0)
    expect(
      store.events('settle', run.id).filter((event) => event.type === 'run.completed')
    ).toHaveLength(1)
  } finally {
    release.resolve()
    store.close()
    await base.close()
  }
})

it.each(['run:start', 'run:step'] as const)(
  '真实 %s 钩子等待时取消，后续钩子及模型请求不再启动',
  async (phase) => {
    const registry = new ExtensionRegistry()
    const entered = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>()
    const cancellation = new AbortController()
    let later = 0,
      observedSignal: AbortSignal | undefined
    await registry.add(
      {
        id: 'cancel-gate',
        setup(api) {
          api.on(phase, async (event) => {
            observedSignal = event.signal
            entered.resolve()
            await release.promise
          })
          api.on(phase, () => {
            later++
          })
        },
      },
      'local'
    )
    registry.seal()
    const base = await openEnvironment({ AGENT_WORKSPACE_MODE: 'off' })
    const store = new AppStore(':memory:')
    const env: Environment = { ...base, harness: { ...base.harness, extensions: registry } }
    try {
      store.ensureSession('hook-cancel', 'scope')
      const run = store.start('hook-cancel', '普通问答', undefined, 'off', { chatMode: 'chat' })
      const model = normal()
      const pending = streamChat(store, run, model, env, 64000, () => {}, cancellation.signal)
      await entered.promise
      cancellation.abort()
      const result = await pending
      expect(observedSignal?.aborted).toBe(true)
      expect(result.status).toBe('paused')
      expect(store.state('hook-cancel').status).toBe('paused')
      expect(model.doStreamCalls).toHaveLength(phase === 'run:start' ? 0 : 1)
      release.resolve()
      await new Promise((resolve) => setImmediate(resolve))
      expect(later).toBe(0)
      expect(
        store.events('hook-cancel', run.id).some((event) => event.type === 'run.completed')
      ).toBe(false)
    } finally {
      release.resolve()
      store.close()
      await base.close()
    }
  }
)

it('真实一次性 CLI 挂起的可信 start hook 仍保持截止时间并持久暂停，不提前返回成功', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-cli-hook-deadline-'))
  try {
    const ext = join(dir, 'trusted-gate.mjs'),
      data = join(dir, 'data')
    await writeFile(
      ext,
      'export default {id:"gate",setup(api){api.on("run:start",()=>new Promise(()=>{}))}}'
    )
    const result = spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL('../apps/cli/src/index.ts', import.meta.url)),
        '--session',
        'deadline',
        '--prompt',
        '普通问答：禁止发出模型请求',
      ],
      {
        cwd: fileURLToPath(new URL('../', import.meta.url)),
        env: {
          PATH: process.env.PATH,
          HOME: dir,
          AGENT_DATA_DIR: data,
          AGENT_PROVIDER: 'compatible',
          AGENT_MODEL: 'local-fixture',
          AGENT_BASE_URL: 'http://127.0.0.1:1/v1',
          AGENT_API_KEY: 'fixture-only',
          AGENT_WORKSPACE_MODE: 'off',
          AGENT_RUN_TIMEOUT_MS: '1000',
          AGENT_EXTENSIONS: JSON.stringify([ext]),
          AGENT_TRUST_LOCAL_EXTENSIONS: '1',
        },
        encoding: 'utf8',
        timeout: 8000,
      }
    )
    expect(result.error).toBeUndefined()
    expect(result.status).toBe(1)
    const store = new AppStore(join(data, 'workbench.sqlite'))
    try {
      expect(store.listRuns('deadline')[0]?.status).toBe('paused')
      expect(store.state('deadline')).toMatchObject({
        status: 'paused',
        budgetReason: 'budget-time',
      })
      expect(store.db.prepare('SELECT count(*) AS n FROM model_calls').get()?.n).toBe(0)
    } finally {
      store.close()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
