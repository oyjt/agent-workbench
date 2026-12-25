import { describe, it, expect } from 'vitest'
import { tool, simulateReadableStream } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { z } from 'zod'
import { fileURLToPath } from 'node:url'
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
  it('preset 共享 runtime；planning 不暴露 Bash，research deny 不被 allow 放宽', async () => {
    const plan = await openEnvironment({ AGENT_PRESET: 'planning' })
    try {
      expect(Object.keys(plan.tools).sort()).toEqual(['current_time'])
    } finally {
      await plan.close()
    }
    const research = await openEnvironment({
      AGENT_PRESET: 'research',
      AGENT_PERMISSIONS: '{"tools":{"replace_text":"allow"}}',
    })
    try {
      expect(research.policy.tools?.replace_text).toBe('deny')
    } finally {
      await research.close()
    }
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
