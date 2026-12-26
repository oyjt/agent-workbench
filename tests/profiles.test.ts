import { it, expect } from 'vitest'
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { generateText } from 'ai'
import { createModel } from '@agent-workbench/core/providers/index'
import {
  loadProfiles,
  publicProfile,
  resolveProfile,
  profileEnvironment,
  modelSettings,
} from '@agent-workbench/core/config/index'
import { openEnvironment } from '@agent-workbench/core/agent/environment'
import { contextForTurn } from '@agent-workbench/core/agent/chat'
import { AppStore } from '@agent-workbench/core/storage/index'
import { sessionScope } from '@agent-workbench/core/storage/scope'
import { spawn } from 'node:child_process'
import { startWebModel } from './fixtures/web-model.ts'
it('模型目录仅接受环境变量凭据；配置及项目规则不会扩大权限', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-profile-')),
    file = join(dir, 'profiles.json'),
    project = join(dir, 'project')
  try {
    const data = {
      default: 'a',
      profiles: [
        {
          id: 'a',
          provider: 'compatible',
          model: 'local',
          baseURL: 'http://127.0.0.1:1234/v1',
          apiKeyEnv: 'TEST_KEY',
          contextWindow: 16000,
          maxOutputTokens: 65536,
        },
        {
          id: 'b',
          provider: 'google',
          model: 'gemini',
          apiKeyEnv: 'MISSING_KEY',
          maxOutputTokens: null,
        },
      ],
    }
    await writeFile(file, JSON.stringify(data))
    const env = { AGENT_PROFILES_FILE: file, TEST_KEY: 'SENSITIVE_DO_NOT_EXPOSE' }
    const catalog = loadProfiles(env),
      a = resolveProfile(env, 'a')
    expect(a.config.apiKey).toBe('SENSITIVE_DO_NOT_EXPOSE')
    expect(JSON.stringify(catalog.profiles.map(publicProfile))).not.toContain(
      'SENSITIVE_DO_NOT_EXPOSE'
    )
    expect(() => resolveProfile(env, 'b')).toThrow('缺少')
    expect(profileEnvironment(env, a).AGENT_CONTEXT_WINDOW).toBe('16000')
    expect(
      profileEnvironment({ ...env, AGENT_MAX_OUTPUT_TOKENS: '8192' }, a).AGENT_MAX_OUTPUT_TOKENS
    ).toBe('65536')
    expect(profileEnvironment(env, catalog.profiles[1]!).AGENT_MAX_OUTPUT_TOKENS).toBe('auto')
    expect(modelSettings(catalog).profiles.map((profile) => profile.maxOutputTokens)).toEqual([
      65536,
      null,
    ])
    expect(
      profileEnvironment(
        { ...env, AGENT_MAX_OUTPUT_TOKENS: '8192' },
        { ...a, maxOutputTokens: undefined }
      ).AGENT_MAX_OUTPUT_TOKENS
    ).toBe('8192')
    await writeFile(
      file,
      JSON.stringify({ ...data, profiles: [{ ...data.profiles[0], apiKey: 'not-allowed' }] })
    )
    expect(() => loadProfiles(env)).toThrow('配置无效')
    await mkdir(project)
    await mkdir(join(project, 'src'))
    await writeFile(join(project, 'AGENTS.md'), '初始规则：只读检查')
    await writeFile(join(project, 'src/AGENTS.md'), '局部规则：确保类型检查')
    const environment = await openEnvironment({
      AGENT_WORKSPACE: project,
      AGENT_WORKSPACE_MODE: 'read-only',
    })
    const store = new AppStore()
    try {
      store.ensureSession('s', 'scope')
      const delta = await contextForTurn(store, 's', environment)
      expect(JSON.stringify(delta?.message)).toContain('初始规则')
      const rules = await environment.tools.read_project_rules.execute?.(
        { path: 'src' },
        { toolCallId: 'r', messages: [], context: {} }
      )
      expect(JSON.stringify(rules)).toContain('局部规则')
      expect(environment.tools.replace_text).toBeUndefined()
      const run = store.start('s', '开始', delta)
      store.complete(run, run.messages)
      expect((await contextForTurn(store, 's', environment))?.message).toBeUndefined()
      await writeFile(join(project, 'AGENTS.md'), '修改后的规则')
      expect(JSON.stringify((await contextForTurn(store, 's', environment))?.message)).toContain(
        '修改后的规则'
      )
      const b = { ...a, id: 'another-profile' }
      expect(await sessionScope(a.config, environment.tools, profileEnvironment(env, a))).not.toBe(
        await sessionScope(b.config, environment.tools, profileEnvironment(env, b))
      )
    } finally {
      store.close()
      await environment.close()
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
it('真实 HTTP loopback 验证官方 Google 与 OpenAI Responses 协议，无付费请求', async () => {
  const paths: string[] = []
  const server = createServer(async (req, res) => {
    const parts: Buffer[] = []
    for await (const p of req) parts.push(Buffer.from(p))
    const body = JSON.parse(Buffer.concat(parts).toString())
    paths.push(req.url ?? '')
    res.setHeader('content-type', 'application/json')
    if (req.url?.includes(':generateContent')) {
      expect(Array.isArray(body.contents)).toBe(true)
      res.end(
        JSON.stringify({
          candidates: [
            { content: { role: 'model', parts: [{ text: 'Google OK' }] }, finishReason: 'STOP' },
          ],
          usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 2, totalTokenCount: 12 },
        })
      )
    } else {
      expect(body.model).toBe('mock-responses')
      res.end(
        JSON.stringify({
          id: 'resp_mock',
          object: 'response',
          created_at: 1,
          status: 'completed',
          model: 'mock-responses',
          output: [
            {
              id: 'msg_1',
              type: 'message',
              role: 'assistant',
              status: 'completed',
              content: [{ type: 'output_text', text: 'Responses OK', annotations: [] }],
            },
          ],
          usage: {
            input_tokens: 10,
            output_tokens: 2,
            total_tokens: 12,
            input_tokens_details: { cached_tokens: 0 },
            output_tokens_details: { reasoning_tokens: 0 },
          },
        })
      )
    }
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const baseURL = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/v1'
  try {
    const google = await generateText({
      model: createModel({ provider: 'google', model: 'mock-google', baseURL, apiKey: 'dummy' }),
      prompt: 'hi',
      maxRetries: 0,
    })
    expect(google.text).toBe('Google OK')
    expect(paths[0]).toContain('generateContent')
    const responses = await generateText({
      model: createModel({
        provider: 'openai-responses',
        model: 'mock-responses',
        baseURL,
        apiKey: 'dummy',
      }),
      prompt: 'hi',
      maxRetries: 0,
    })
    expect(responses.text).toBe('Responses OK')
    expect(paths[1]).toContain('/responses')
  } finally {
    server.closeAllConnections()
    await new Promise<void>((r) => server.close(() => r()))
  }
}, 20_000)
it('真实 Hono 创建不同模型会话且不能由客户端偷换模型', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-model-ui-')),
    provider = await startWebModel(),
    file = join(dir, 'profiles.json')
  const listener = createServer().listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const port = (listener.address() as AddressInfo).port
  await new Promise<void>((r) => listener.close(() => r()))
  await writeFile(
    file,
    JSON.stringify({
      default: 'one',
      profiles: [
        {
          id: 'one',
          provider: 'compatible',
          model: 'model-one',
          baseURL: provider.url,
          apiKeyEnv: 'DUMMY_KEY',
        },
        {
          id: 'two',
          provider: 'compatible',
          model: 'model-two',
          baseURL: provider.url,
          apiKeyEnv: 'DUMMY_KEY',
        },
      ],
    })
  )
  const child = spawn(process.execPath, ['apps/server/src/index.ts'], {
    env: {
      ...process.env,
      AGENT_PORT: String(port),
      AGENT_DATA_DIR: dir,
      AGENT_PROFILES_FILE: file,
      DUMMY_KEY: 'DO_NOT_EXPOSE',
      AGENT_SESSION: '',
      AGENT_PROFILE: '',
      AGENT_WORKSPACE_MODE: 'off',
      AGENT_WORKSPACE: '',
      AGENT_MCP_CONFIG: '',
      AGENT_SKILLS_DIR: '',
      AGENT_PERMISSIONS: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let logs = ''
  child.stdout.on('data', (b) => (logs += String(b)))
  child.stderr.on('data', (b) => (logs += String(b)))
  const base = 'http://127.0.0.1:' + port
  const call = (path: string, body?: unknown) =>
    fetch(
      base + path,
      body === undefined
        ? {}
        : {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          }
    )
  try {
    const end = Date.now() + 25000
    while (!logs.includes('Agent Workbench http') && Date.now() < end)
      await new Promise((r) => setTimeout(r, 100))
    expect(logs).toContain('Agent Workbench http')
    const models = await (await call('/api/models')).text()
    expect(models).toContain('model-two')
    expect(models).not.toContain('DO_NOT_EXPOSE')
    const one = (await (await call('/api/sessions', { profile: 'one' })).json()) as {
      id: string
      model: { model: string }
    }
    const two = (await (await call('/api/sessions', { profile: 'two' })).json()) as {
      id: string
      model: { model: string }
    }
    expect(one.model.model).toBe('model-one')
    expect(two.model.model).toBe('model-two')
    expect(
      (
        await call('/api/sessions/' + one.id + '/chat', {
          action: 'send',
          text: '你好',
          profile: 'two',
        })
      ).status
    ).toBe(400)
    for (const session of [one, two]) {
      const res = await call('/api/sessions/' + session.id + '/chat', {
        action: 'send',
        text: '你好',
      })
      expect(res.ok).toBe(true)
      await res.text()
    }
    const concurrent = await Promise.all(
      Array.from(
        { length: 5 },
        async () =>
          (await (await call('/api/sessions', { profile: 'one' })).json()) as { id: string }
      )
    )
    const responses = await Promise.all(
      concurrent.map((session) =>
        call('/api/sessions/' + session.id + '/chat', { action: 'send', text: '并发请求' })
      )
    )
    expect(responses.filter((r) => r.status === 429)).toHaveLength(1)
    expect(responses.filter((r) => r.ok)).toHaveLength(4)
    await Promise.all(responses.map((r) => r.text()))
    const listed = await (await call('/api/sessions')).text()
    expect(listed).toContain(one.id)
    expect(listed).toContain(two.id)
    expect((await (await call('/api/sessions/' + one.id)).json()).model.model).toBe('model-one')
  } finally {
    if (child.exitCode === null) {
      const done = once(child, 'exit')
      child.kill('SIGKILL')
      await done
    }
    await provider.close()
    await rm(dir, { recursive: true, force: true })
  }
}, 45_000)
