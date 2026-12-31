import { describe, it, expect } from 'vitest'
import { tool, simulateReadableStream } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { z } from 'zod'
import { fileURLToPath } from 'node:url'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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

it('扩展 setup 整批提交；异常及已捕获的碰撞均关闭暂存资源且不注册任何贡献', async () => {
  const registry = new ExtensionRegistry()
  let closed = 0
  const handler = () => {
    closed++
  }
  const failed = {
    id: 'atomic',
    setup(api: import('@agent-workbench/core/extensions/index').ExtensionAPI) {
      api.on('close', handler)
      api.registerTool('real_echo', tool({ inputSchema: z.object({}), execute: async () => 'ok' }))
      api.addContext('fact', () => 'not exposed')
      api.addPromptSection({ id: 'hint', order: 1, text: 'not exposed' })
      api.registerCommand('custom', () => 'not exposed')
      api.registerUI('label', 'not exposed')
      try {
        // 跨 tool / command 名称、保留名与环境内建边界。
        api.registerCommand('real_echo', () => 'unsafe')
      } catch {
        /* setup 错误不能吞掉后继续提交 */
      }
    },
  }
  await expect(registry.add(failed, 'partial')).rejects.toThrow('冲突')
  expect(closed).toBe(1)
  expect(registry.info()).toMatchObject({ ids: [], commands: [], ui: [] })
  expect(registry.prompts).toEqual([])
  expect(registry.fingerprints).toEqual([])
  expect(Object.keys(registry.tools)).toEqual([])
  expect(await registry.collectContext('s')).toEqual([])
  // 同一 ID、工具名可重新验证注册，旧失败未留下隐藏状态。
  let escaped!: import('@agent-workbench/core/extensions/index').ExtensionAPI
  await registry.add(
    {
      id: 'atomic',
      setup(api) {
        escaped = api
        api.registerTool('real_echo', builtinTools.current_time)
        api.on('close', handler)
      },
    },
    'ready'
  )
  expect(registry.toolOwner('real_echo')).toBe('atomic')
  expect(() => escaped.registerCommand('late', () => 'late')).toThrow('关闭')
  await expect(
    registry.add(
      {
        id: 'another',
        setup(api) {
          api.registerCommand('models', () => 'bad')
        },
      },
      'x'
    )
  ).rejects.toThrow('冲突')
  await Promise.all([registry.close(), registry.close()])
  expect(closed).toBe(2)
})

it('扩展 setup/close 超时边界是真实等待；晚到注册失败，其他 cleanup 不被跳过', async () => {
  const registry = new ExtensionRegistry()
  const release = Promise.withResolvers<void>()
  let closed = 0,
    delayedRejected = false,
    aborted = false
  const started = Date.now()
  await expect(
    registry.add(
      {
        id: 'hang',
        async setup(api) {
          api.on('close', () => {
            closed++
          })
          api.signal.addEventListener('abort', () => {
            aborted = true
          })
          await release.promise
          try {
            api.registerCommand('late', () => 'late')
          } catch {
            delayedRejected = true
          }
        },
      },
      'test'
    )
  ).rejects.toThrow('超时')
  expect(Date.now() - started).toBeLessThan(6500)
  expect(aborted).toBe(true)
  expect(closed).toBe(1)
  release.resolve()
  await new Promise((resolve) => setImmediate(resolve))
  expect(delayedRejected).toBe(true)
  expect(registry.info().ids).toEqual([])
  await registry.add(
    {
      id: 'cleanup',
      setup(api) {
        api.on('close', () => new Promise<void>(() => {}))
        api.on('close', () => {
          closed++
        })
      },
    },
    'x'
  )
  const closing = Date.now()
  await registry.close()
  expect(Date.now() - closing).toBeLessThan(1800)
  expect(closed).toBe(2)
}, 9000)

it('真实一次性 CLI 上下文挂起，超时不退出假成功、不启动模型、不持久化部分 Run', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-cli-context-deadline-'))
  try {
    const ext = join(dir, 'trusted-context.mjs'),
      data = join(dir, 'data')
    await writeFile(
      ext,
      'export default {id:"gate",setup(api){api.addContext("first",()=>"not committed");api.addContext("hung",()=>new Promise(()=>{}))}}'
    )
    const result = spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL('../apps/cli/src/index.ts', import.meta.url)),
        '--session',
        'deadline',
        '--prompt',
        '禁止发出模型请求',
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
    expect(result.stdout).toContain('未创建新的 Run')
    const store = new AppStore(join(data, 'workbench.sqlite'))
    try {
      expect(store.listRuns('deadline')).toEqual([])
      expect(store.db.prepare('SELECT count(*) AS n FROM model_calls').get()?.n).toBe(0)
      expect(store.contextHash('deadline')).toBeUndefined()
    } finally {
      store.close()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('上下文和显式命令的共享截止时间可取消，不返回迟到结果', async () => {
  const registry = new ExtensionRegistry()
  const controller = new AbortController(),
    commandController = new AbortController()
  const entered = Promise.withResolvers<void>(),
    commandEntered = Promise.withResolvers<void>()
  const late = Promise.withResolvers<string>()
  let nextContext = 0
  await registry.add(
    {
      id: 'callbacks',
      setup(api) {
        api.addContext('gate', () => {
          entered.resolve()
          return late.promise
        })
        api.addContext('later', () => {
          nextContext++
          return 'not yet'
        })
        api.registerCommand('local', () => {
          commandEntered.resolve()
          return late.promise
        })
      },
    },
    'x'
  )
  registry.seal()
  const context = registry.collectContext('s', controller.signal)
  await entered.promise
  controller.abort()
  await expect(context).rejects.toThrow('上下文收集失败')
  const command = registry.commands.get('local')!('', {
    session: 's',
    signal: commandController.signal,
  })
  await commandEntered.promise
  commandController.abort()
  await expect(command).rejects.toThrow('命令失败')
  late.resolve('too late')
  expect(nextContext).toBe(0)
  await registry.close()
})

it('目录真实来源、Provider 参数、注册与策略禁用状态；可信本地工具 schema 去除默认值', async () => {
  const { ExecutionCatalog } = await import('../apps/server/src/execution-catalog.ts')
  const dir = await mkdtemp(join(tmpdir(), 'aw-catalog-tool-sources-'))
  try {
    // 使用带 SDK tool/schema 的真实 fixture，保留同名命令与工具案例之外的来源。
    const base = {
      AGENT_DATA_DIR: dir,
      AGENT_WORKSPACE_MODE: 'off',
      AGENT_EXTENSIONS: JSON.stringify([fixture]),
      AGENT_TRUST_LOCAL_EXTENSIONS: '1',
      AGENT_PROVIDER: 'compatible',
      AGENT_MODEL: 'deepseek-v4.1-flash-1214',
      AGENT_BASE_URL: 'http://127.0.0.1:1/v1',
      AGENT_API_KEY: 'fixture-only',
      AGENT_SEARCH_PROVIDER: 'native',
    }
    for (const provider of ['compatible', 'openai-responses'] as const) {
      for (const policy of ['allow', 'ask'] as const) {
        const catalog = await ExecutionCatalog.build({
          ...base,
          AGENT_PROVIDER: provider,
          AGENT_MODEL: provider === 'compatible' ? base.AGENT_MODEL : 'gpt-5',
          AGENT_PERMISSIONS: JSON.stringify({ tools: { web_search: policy } }),
        })
        try {
          const items = catalog.select()!.tools
          const search = items.find((t) => t.name === 'web_search')
          expect(search).toMatchObject({
            sourceKind: 'provider',
            enabled: policy === 'allow',
            permission: policy === 'allow' ? 'allow' : 'deny',
            availability: provider === 'compatible' ? 'request-parameter' : 'provider-native',
          })
          if (provider === 'compatible') expect(search?.schema).toBeUndefined()
          expect(items.find((t) => t.name === 'example_echo')).toMatchObject({
            sourceKind: 'plugin',
            sourceId: 'example',
            availability: 'registered',
            permission: 'ask',
            deferred: true,
            schema: expect.stringContaining('text'),
          })
          expect(items.find((t) => t.name === 'search_tools')).toMatchObject({
            sourceKind: 'runtime',
            availability: 'run-bound',
          })
          const env = catalog.take(catalog.select()!)
          try {
            expect(env?.tools.web_search).toBeUndefined()
          } finally {
            await env?.close()
          }
        } finally {
          await catalog.close()
        }
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('真实本地模块后续 setup 失败或工作区初始化失败，已获得的资源均关闭', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-extension-cleanup-'))
  try {
    const marker = join(dir, 'close.txt')
    const first = join(dir, 'first.mjs'),
      bad = join(dir, 'bad.mjs')
    const module = (id: string, fail: boolean) =>
      `import {appendFileSync} from 'node:fs';export default {id:${JSON.stringify(id)},setup(api){api.on('close',()=>appendFileSync(${JSON.stringify(marker)},${JSON.stringify(id + '\n')}));${fail ? "throw Error('setup failed')" : ''}}}`
    await writeFile(first, module('first', false))
    await writeFile(bad, module('bad', true))
    const env = {
      AGENT_EXTENSIONS: JSON.stringify([first, bad]),
      AGENT_TRUST_LOCAL_EXTENSIONS: '1',
      AGENT_DATA_DIR: dir,
    }
    await expect(loadExtensions(env)).rejects.toThrow('setup failed')
    expect((await readFile(marker, 'utf8')).trim().split('\n')).toEqual(['bad', 'first'])
    await expect(
      openEnvironment({
        ...env,
        AGENT_EXTENSIONS: JSON.stringify([first]),
        AGENT_WORKSPACE: join(dir, 'missing'),
        AGENT_WORKSPACE_MODE: 'off',
      })
    ).rejects.toThrow('AGENT_WORKSPACE_MODE')
    expect((await readFile(marker, 'utf8')).trim().split('\n')).toEqual(['bad', 'first', 'first'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
