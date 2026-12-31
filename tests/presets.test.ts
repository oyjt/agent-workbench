import { expect, it } from 'vitest'
import { Hono } from 'hono'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mountChat } from '../apps/server/src/chat.ts'
import { AppStore } from '@agent-workbench/core/storage/index'
import { openEnvironment } from '@agent-workbench/core/agent/environment'
import { runLimits } from '@agent-workbench/core/agent/limits'
import { allowedPresets } from '@agent-workbench/core/presets/index'
import type { ToolInfo } from '@agent-workbench/protocol/search'
import type { Session, Listing } from '@agent-workbench/protocol/api'
import { MockLanguageModelV4 } from 'ai/test'
import { simulateReadableStream } from 'ai'
import { streamChat } from '@agent-workbench/core/agent/chat'
import { startWebModel } from './fixtures/web-model.ts'

it('预设限制技能、命令、动态工具和预算；不能通过配置提高全局上限', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-presets-skills-'))
  for (const name of ['yes', 'no', 'invalid']) {
    await mkdir(join(dir, name))
    await writeFile(
      join(dir, name, 'SKILL.md'),
      name === 'invalid' ? '无效' : `---\nname: ${name}\ndescription: 描述\n---\n正文`
    )
  }
  const env = {
    AGENT_PRESET: 'research',
    AGENT_DATA_DIR: dir,
    AGENT_SKILLS_DIR: dir,
    AGENT_MAX_STEPS: '2',
    AGENT_MAX_OUTPUT_TOKENS: '256',
    AGENT_RUN_MAX_TOKENS: '2000',
    AGENT_RUN_TIMEOUT_MS: '2000',
    AGENT_MCP_CONFIG: join(dir, '不存在.json'),
    AGENT_PERMISSIONS: '{"tools":{"replace_text":"allow"}}',
    AGENT_PRESETS_JSON: JSON.stringify({
      research: {
        skills: ['yes'],
        tools: ['load_skill'],
        steps: 32,
        output: 4096,
        tokens: 1000,
        timeout: 5000,
      },
    }),
  }
  const opened = await openEnvironment(env)
  try {
    expect(allowedPresets(env)).toEqual(['research', 'planning'])
    expect(Object.keys(opened.tools)).toEqual(['load_skill'])
    expect(opened.policy.tools?.replace_text).toBe('deny')
    expect(opened.harness.management.mcp).toEqual([])
    expect(opened.harness.management.testMcp).toBeUndefined()
    expect(opened.harness.management.skills.map((s) => s.name)).toEqual(['yes'])
    await expect(opened.harness.management.previewSkill('no')).rejects.toThrow()
    expect(await opened.harness.management.previewSkill('yes')).toContain('正文')
    expect(runLimits(env)).toEqual({ steps: 2, output: 256, tokens: 1000, timeout: 2000 })
    const invalidOnly = await openEnvironment({
      AGENT_SKILLS_DIR: dir,
      AGENT_PRESETS_JSON: JSON.stringify({ general: { skills: ['invalid'] } }),
    })
    try {
      expect(invalidOnly.harness.management.skills).toEqual([{ name: 'invalid', valid: false }])
      expect(invalidOnly.tools.load_skill).toBeUndefined()
    } finally {
      await invalidOnly.close()
    }
  } finally {
    await opened.close()
    await rm(dir, { recursive: true, force: true })
  }
})

it('Hono + 真实 SDK 请求：冻结预设、首选模型、工具与提示、原生搜索禁用，模型分支不改预设', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-presets-api-'))
  const provider = await startWebModel()
  const old = process.env
  process.env = {
    ...old,
    AGENT_DATA_DIR: dir,
    AGENT_PRESET: 'research',
    AGENT_PROFILE: '',
    AGENT_PROFILES_FILE: join(dir, 'models.json'),
    AGENT_WORKSPACES_FILE: '',
    AGENT_WORKSPACE: '',
    AGENT_WORKSPACE_MODE: 'off',
    AGENT_WORKSPACE_ID: '',
    AGENT_MCP_CONFIG: '',
    AGENT_SKILLS_DIR: '',
    AGENT_PERMISSIONS: '{"tools":{"web_search":"allow","current_time":"deny"}}',
    AGENT_SEARCH_PROVIDER: 'native',
    AGENT_SETTINGS_FILE: '',
    AW_PRESET_KEY: 'MOCK',
  }
  const profiles = ['a', 'b', 'native'].map((id) => ({
    id,
    provider: id === 'native' ? 'openai-responses' : 'compatible',
    model: id === 'native' ? 'gpt-5' : id,
    baseURL: provider.url,
    apiKeyEnv: 'AW_PRESET_KEY',
  }))
  await writeFile(process.env.AGENT_PROFILES_FILE!, JSON.stringify({ default: 'a', profiles }))
  const store = new AppStore(),
    app = new Hono()
  app.onError((error, c) => c.json({ error: error.message }, 400))
  let web: Awaited<ReturnType<typeof mountChat>> | undefined
  const request = (path: string, body?: unknown) =>
    app.request(
      path,
      body === undefined
        ? {}
        : {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          }
    )
  const config = {
    research: {
      prompt: '受限真实测试指令',
      profile: 'b',
      tools: ['current_time', 'update_plan'],
      output: 128,
    },
  }
  try {
    web = await mountChat(app, store)
    const legacy = (await (await request('/api/sessions', { profile: 'a' })).json()) as Session
    expect((await request('/api/sessions', { preset: 'coding' })).ok).toBe(false)
    expect(
      (await request('/api/settings/presets', { general: { tools: ['create_file'] } })).ok
    ).toBe(false)
    expect((await request('/api/settings/presets', config)).ok).toBe(true)
    expect(await (await request('/api/sessions/' + legacy.id)).json()).toMatchObject({
      readOnly: true,
    })
    const created = await request('/api/sessions', { preset: 'research' })
    expect(created.status).toBe(201)
    const session = (await created.json()) as Session
    expect(session).toMatchObject({ preset: 'research', profile: 'b' })
    const catalog = (await (await request('/api/tools?session=' + session.id)).json()) as {
      tools: ToolInfo[]
    }
    expect(catalog.tools.find((t) => t.name === 'current_time')).toMatchObject({
      sourceKind: 'builtin',
      sourceId: 'core',
      availability: 'registered',
      permission: 'deny',
      enabled: false,
      schema: expect.stringContaining('object'),
    })
    expect(catalog.tools.find((t) => t.name === 'web_fetch')).toMatchObject({
      availability: 'disabled',
      permission: 'deny',
      enabled: false,
    })
    expect(catalog.tools.find((t) => t.name === 'update_plan')).toMatchObject({
      sourceKind: 'runtime',
      availability: 'run-bound',
      enabled: true,
      permission: 'allow',
    })
    expect(catalog.tools.find((t) => t.name === 'artifact_create')).toMatchObject({
      availability: 'disabled',
      enabled: false,
      permission: 'deny',
    })
    const chat = await request('/api/sessions/' + session.id + '/chat', {
      action: 'send',
      text: '预设执行',
      chatMode: 'agent',
      searchMode: 'on',
    })
    expect(chat.ok).toBe(true)
    expect(await chat.text()).toContain('已处理')
    expect(provider.body().model).toBe('b')
    expect(JSON.stringify(provider.body())).toContain('受限真实测试指令')
    const body = provider.body()
    expect(body.max_tokens).toBe(128)
    const toolNames = (body.tools as { function?: { name: string } }[]).map((t) => t.function?.name)
    expect(toolNames).toEqual(['update_plan'])
    expect(catalog.tools.filter((t) => t.enabled).map((t) => t.name)).toEqual(toolNames)
    const listing = (await (await request('/api/sessions')).json()) as Listing
    const confirmation = listing.profiles!.find((p) => p.id === 'native')!.switchKey
    const branchResponse = await request('/api/sessions/' + session.id + '/switch-model', {
      profile: 'native',
      confirmation,
    })
    expect(branchResponse.status).toBe(201)
    const branch = (await branchResponse.json()) as Session
    expect(branch).toMatchObject({
      preset: 'research',
      profile: 'native',
      parentSession: session.id,
      model: { nativeSearch: false },
    })
    const stream = await request('/api/sessions/' + branch.id + '/chat', {
      action: 'send',
      text: '搜索',
      searchMode: 'on',
    })
    expect(await stream.text()).toContain('原生搜索未启用')
    expect(store.session(branch.id).preset).toBe('research')
  } finally {
    await web?.close()
    if (!web) store.close()
    process.env = old
    await provider.close()
    await rm(dir, { recursive: true, force: true })
  }
})

it('委派子 Agent 不隐式新增 plan/archive 等预设禁止工具', async () => {
  const store = new AppStore(),
    env = await openEnvironment({
      AGENT_PRESETS_JSON: JSON.stringify({ general: { tools: ['delegate', 'current_time'] } }),
    })
  const usage = {
    inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 1, text: 1, reasoning: 0 },
  }
  try {
    store.ensureSession('parent', 'scope')
    let run = store.start('parent', '委派子任务')
    const mock = new MockLanguageModelV4({
      doStream: async () => ({
        stream: simulateReadableStream({
          chunks: [
            {
              type: 'tool-call',
              toolCallId: 'delegate1',
              toolName: 'delegate',
              input: '{"tasks":["研究"]}',
            },
            { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage },
          ],
        }),
      }),
    })
    expect((await streamChat(store, run, mock, env, 64000, () => {})).status).toBe('awaiting')
    store.decide('parent', store.pending(run.id)[0].id, true)
    run = store.claim('parent')
    let child = 0
    const answer = new MockLanguageModelV4({
      doStream: async (opts) => {
        if (JSON.stringify(opts.prompt).includes('独立只读子任务')) {
          child++
          expect(opts.tools?.map((t) => ('name' in t ? t.name : ''))).toEqual(['current_time'])
        }
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: 'text-start', id: 't' },
              { type: 'text-delta', id: 't', delta: '完成' },
              { type: 'text-end', id: 't' },
              { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage },
            ],
          }),
        }
      },
    })
    expect((await streamChat(store, run, answer, env, 64000, () => {})).status).toBe('completed')
    expect(child).toBe(1)
  } finally {
    await env.close()
    store.close()
  }
})
