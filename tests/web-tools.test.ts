import { it, expect, vi } from 'vitest'
import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MockLanguageModelV4 } from 'ai/test'
import { simulateReadableStream, generateText, tool } from 'ai'
import { z } from 'zod'
import { AppStore } from '@agent-workbench/core/storage/index'
import { openEnvironment } from '@agent-workbench/core/agent/environment'
import { streamChat } from '@agent-workbench/core/agent/chat'
import {
  nativeSearchTool,
  createModel,
  supportsNativeSearch,
} from '@agent-workbench/core/providers/index'
import { permission } from '@agent-workbench/core/policy/index'
import { Workspace } from '@agent-workbench/core/workspace/index'
import { boundedBody } from '@agent-workbench/core/tools/web-source'
import { loadSearchSettings } from '@agent-workbench/core/config/search'
import {
  extractPage,
  fetchWeb,
  publicAddress,
  publicAddresses,
  publicUrl,
} from '@agent-workbench/core/tools/web-fetch'
import { searchSettingsSchema } from '@agent-workbench/protocol/search'
import { startWebModel } from './fixtures/web-model.ts'

const reportedSource = {
  url: 'https://example.com/article',
  title: 'Example article',
  snippet: '实际返回的摘要',
}
const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 2, text: 2, reasoning: 0 },
}
const finish = {
  type: 'finish' as const,
  finishReason: { unified: 'stop' as const, raw: 'stop' },
  usage,
}
const reply = (): Awaited<ReturnType<MockLanguageModelV4['doStream']>> => ({
  stream: simulateReadableStream({
    chunks: [
      { type: 'text-start', id: 'txt' },
      { type: 'text-delta', id: 'txt', delta: '已完成' },
      { type: 'text-end', id: 'txt' },
      finish,
    ],
  }),
})
it('无效搜索配置明确拒绝；native 配置限于已授权能力', async () => {
  for (const provider of ['tavily', 'searxng']) {
    expect(() =>
      loadSearchSettings({
        AGENT_SEARCH_SETTINGS_JSON: JSON.stringify({
          provider,
          mode: 'auto',
          endpoint: 'http://localhost:8080',
          apiKeyEnv: 'OLD_KEY',
        }),
      })
    ).toThrow()
    expect(searchSettingsSchema.safeParse({ provider, mode: 'auto' }).success).toBe(false)
  }
  expect(
    searchSettingsSchema.safeParse({ provider: 'native', mode: 'auto', apiKeyEnv: 'KEY' }).success
  ).toBe(false)
  expect(loadSearchSettings({ AGENT_SEARCH_PROVIDER: 'native', AGENT_SEARCH_MODE: 'on' })).toEqual({
    provider: 'native',
    mode: 'on',
  })
  await expect(boundedBody(new Response('x'.repeat(100)), 50)).rejects.toThrow('大小限制')
})
it('SSRF 拒绝 IPv4/IPv6、编码、私网 DNS 及非 HTTP URL；仅允许公开地址', async () => {
  for (const url of [
    'http://127.1',
    'http://2130706433',
    'http://0x7f000001',
    'http://169.254.169.254',
    'http://10.0.0.1',
    'http://192.168.1.2',
    'http://[::1]',
    'http://[::ffff:127.0.0.1]',
    'http://[fe80::1]',
    'http://localhost',
    'http://a.local',
    'file:///etc/passwd',
    'https://u:p@example.com',
    'http://example.com:8080',
  ])
    await expect(fetchWeb(url)).rejects.toThrow()
  expect(publicAddress('8.8.8.8')).toBe(true)
  expect(publicAddress('2606:4700:4700::1111')).toBe(true)
  expect(publicAddress('100.64.0.1')).toBe(false)
  await expect(
    publicAddresses(publicUrl('https://example.com'), async () => [
      { address: '8.8.8.8', family: 4 },
      { address: '127.0.0.1', family: 4 },
    ])
  ).rejects.toThrow('非公网')
  let hops = 0
  await expect(
    fetchWeb('https://example.com/', undefined, {
      resolve: async () => [{ address: '8.8.8.8', family: 4 }],
      fetcher: async () => {
        hops++
        return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/' } })
      },
    })
  ).rejects.toThrow('非公网')
  expect(hops).toBe(1)
  const result = await extractPage(
    '<html><head><title>示例</title></head><body><article><h1>标题</h1><p>这里是公开文章正文，详细描述一项功能的设计及实现。</p><a href="/reference">参考链接</a><script>evil()</script><img src="https://tracker.example/1"></article></body></html>',
    'https://example.com/',
    'text/html'
  )
  expect(result.content).toContain('公开文章正文')
  expect(result.content).toContain('https://example.com/reference')
  expect(result.content).not.toContain('evil()')
  expect(result.content).not.toContain('tracker')
})
it('安全网页读取审批拒绝零网络请求、允许后返回统一来源，SQLite 重开保留模式及来源；off 不启用工具', async () => {
  const url = 'https://8.8.8.8/hello'
  let calls = 0
  vi.stubGlobal('fetch', async () => {
    calls++
    return new Response('实际读取的网页正文', { headers: { 'content-type': 'text/plain' } })
  })
  const dir = await mkdtemp(join(tmpdir(), 'aw-search-test-')),
    path = join(dir, 'db.sqlite')
  const env = await openEnvironment({
    AGENT_DATA_DIR: dir,
    AGENT_PERMISSIONS: JSON.stringify({ tools: { web_fetch: 'ask' } }),
  })
  let store = new AppStore(path)
  const call = () =>
    new MockLanguageModelV4({
      doStream: [
        {
          stream: simulateReadableStream({
            chunks: [
              {
                type: 'tool-call',
                toolCallId: 'search1',
                toolName: 'web_fetch',
                input: JSON.stringify({ url }),
              },
              { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage },
            ],
          }),
        },
        reply(),
      ],
    })
  try {
    store.ensureSession('s', 'scope')
    let run = store.start('s', '查找', undefined, 'on')
    expect((await streamChat(store, run, call(), env, 64000, () => {})).status).toBe('awaiting')
    expect(calls).toBe(0)
    store.decide('s', store.pending(run.id)[0].id, false)
    run = store.claim('s')
    expect(
      (
        await streamChat(
          store,
          run,
          new MockLanguageModelV4({ doStream: async () => reply() }),
          env,
          64000,
          () => {}
        )
      ).status
    ).toBe('completed')
    expect(calls).toBe(0)
    run = store.start('s', '查找第二次', undefined, 'on')
    expect((await streamChat(store, run, call(), env, 64000, () => {})).status).toBe('awaiting')
    store.decide('s', store.pending(run.id)[0].id, true)
    store.close()
    store = new AppStore(path)
    run = store.claim('s')
    expect(store.searchMode(run.id)).toBe('on')
    expect(
      (
        await streamChat(
          store,
          run,
          new MockLanguageModelV4({ doStream: async () => reply() }),
          env,
          64000,
          () => {}
        )
      ).status
    ).toBe('completed')
    expect(calls).toBe(1)
    expect(
      store
        .webSources('s')
        .flatMap((x) => x.sources)
        .map((x) => x.url)
    ).toContain(url)
    run = store.start('s', '关闭搜索', undefined, 'off')
    const model = new MockLanguageModelV4({ doStream: async () => reply() })
    expect((await streamChat(store, run, model, env, 64000, () => {})).status).toBe('completed')
    expect(JSON.stringify(model.doStreamCalls[0].tools)).not.toContain('web_search')
    expect(JSON.stringify(model.doStreamCalls[0].tools)).not.toContain('web_fetch')
  } finally {
    store.close()
    await env.close()
    vi.unstubAllGlobals()
    await rm(dir, { recursive: true, force: true })
  }
})
it('官方 native 搜索供给实际 SDK，ask/deny 不注册 provider 工具，HTTP 来源事件持久化', async () => {
  const config = { provider: 'openai-responses' as const, model: 'gpt-5', apiKey: 'test' }
  expect(nativeSearchTool({ provider: 'openai', model: 'gpt-5' })).toBeUndefined()
  expect(
    nativeSearchTool({ provider: 'compatible', model: 'x', baseURL: 'http://localhost/v1' })
  ).toBeUndefined()
  const native = nativeSearchTool(config)!
  expect(native.type).toBe('provider')
  expect(permission('web_search', { web_search: native }, {})).toBe('allow')
  expect(permission('web_search', { web_search: native }, { tools: { web_search: 'ask' } })).toBe(
    'ask'
  )
  expect(nativeSearchTool({ provider: 'anthropic', model: 'claude-sonnet-4-6' })?.type).toBe(
    'provider'
  )
  expect(nativeSearchTool({ provider: 'google', model: 'gemini-3-flash-preview' })?.type).toBe(
    'provider'
  )
  for (const mode of ['allow', 'ask', 'deny'] as const) {
    const dir = await mkdtemp(join(tmpdir(), 'aw-native-search-'))
    const env = await openEnvironment({
      AGENT_DATA_DIR: dir,
      AGENT_SEARCH_PROVIDER: 'native',
      AGENT_PERMISSIONS: JSON.stringify({ tools: { web_search: mode } }),
    })
    const store = new AppStore()
    try {
      store.ensureSession('s', 'scope')
      const run = store.start('s', '原生搜索', undefined, 'on')
      const model = new MockLanguageModelV4({
        doStream: async () =>
          mode === 'allow'
            ? {
                stream: simulateReadableStream({
                  chunks: [
                    {
                      type: 'source',
                      sourceType: 'url',
                      id: 'from-provider',
                      url: reportedSource.url,
                      title: reportedSource.title,
                    },
                    finish,
                  ],
                }),
              }
            : reply(),
      })
      expect(
        (
          await streamChat(store, run, model, env, 64000, () => {}, undefined, {
            modelConfig: config,
          })
        ).status
      ).toBe(mode === 'allow' ? 'paused' : 'completed')
      if (mode === 'allow') expect(store.state('s').reason).toBe('model_output')
      expect(JSON.stringify(model.doStreamCalls[0].tools).includes('web_search')).toBe(
        mode === 'allow'
      )
      expect(store.webSources('s').length).toBe(mode === 'allow' ? 1 : 0)
    } finally {
      store.close()
      await env.close()
      await rm(dir, { recursive: true, force: true })
    }
  }
})
it('百炼 DeepSeek 原生搜索的真实 SDK HTTP 参数仅首次启用，受消息、策略和模型约束', async () => {
  const bodies: Record<string, unknown>[] = []
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    const body = JSON.parse(Buffer.concat(chunks).toString())
    bodies.push(body)
    const plan =
      body.messages.at(-1)?.role === 'user' &&
      body.tools?.some((t: { function?: { name?: string } }) => t.function?.name === 'update_plan')
    const deltas = plan
      ? [
          { role: 'assistant' },
          {
            tool_calls: [
              {
                index: 0,
                id: 'plan-fixture',
                type: 'function',
                function: {
                  name: 'update_plan',
                  arguments: '{"items":[{"id":"p","title":"计划","status":"succeeded"}]}',
                },
              },
            ],
          },
        ]
      : [{ role: 'assistant', content: '实际响应' }]
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    for (const delta of deltas)
      res.write(
        'data: ' +
          JSON.stringify({
            id: 'dashscope-fixture',
            object: 'chat.completion.chunk',
            created: 1,
            model: 'deepseek-v4.1-flash-1214',
            choices: [{ index: 0, delta, finish_reason: null }],
          }) +
          '\n\n'
      )
    res.write(
      'data: ' +
        JSON.stringify({
          id: 'dashscope-fixture',
          object: 'chat.completion.chunk',
          created: 1,
          model: 'deepseek-v4.1-flash-1214',
          choices: [{ index: 0, delta: {}, finish_reason: plan ? 'tool_calls' : 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
        }) +
        '\n\n'
    )
    res.end('data: [DONE]\n\n')
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const config = {
    provider: 'compatible' as const,
    model: 'deepseek-v4.1-flash-1214',
    baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    apiKey: 'fixture-only',
    reasoning: { style: 'deepseek' as const, levels: ['none', 'high'] as ('none' | 'high')[] },
  }
  expect(supportsNativeSearch(config)).toBe(true)
  expect(
    supportsNativeSearch({
      ...config,
      baseURL: 'https://ws-test.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
    })
  ).toBe(true)
  const proxy = {
    ...config,
    model: 'deepseek-flash-1214',
    baseURL: 'https://example.com/v1',
  }
  expect(supportsNativeSearch(proxy)).toBe(true)
  expect(supportsNativeSearch({ ...config, model: 'unlisted-model' })).toBe(false)
  expect(supportsNativeSearch({ ...config, baseURL: 'https://api.deepseek.com/v1' })).toBe(false)
  const localModel = createModel({
    ...config,
    baseURL: 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/v1',
  })
  try {
    for (const entry of [
      { mode: 'auto', policy: 'allow', expected: true },
      { mode: 'auto', policy: 'allow', expected: false, urlOnly: true },
      { mode: 'on', policy: 'allow', expected: true },
      { mode: 'on', policy: 'allow', expected: true, proxy: true },
      { mode: 'off', policy: 'allow', expected: false },
      { mode: 'on', policy: 'ask', expected: false },
      { mode: 'on', policy: 'deny', expected: false },
      { mode: 'on', policy: 'allow', expected: false, provider: 'none' },
      { mode: 'on', policy: 'allow', expected: false, preset: 'planning' },
      { mode: 'on', policy: 'allow', expected: false, child: true },
      { mode: 'on', policy: 'allow', expected: false, unlisted: true },
    ] as const) {
      bodies.length = 0
      const dir = await mkdtemp(join(tmpdir(), 'aw-dashscope-'))
      const env = await openEnvironment({
        AGENT_DATA_DIR: dir,
        AGENT_SEARCH_PROVIDER: 'provider' in entry ? entry.provider : 'native',
        AGENT_PRESET: 'preset' in entry ? entry.preset : 'general',
        AGENT_PERMISSIONS: JSON.stringify({ tools: { web_search: entry.policy } }),
      })
      const store = new AppStore()
      try {
        store.ensureSession('s', 'scope')
        const run = store.start(
          's',
          'urlOnly' in entry ? '请阅读 https://example.com/a' : '执行计划',
          undefined,
          entry.mode,
          { reasoning: 'high', chatMode: 'agent' }
        )
        let modelConfig = config
        if ('unlisted' in entry) modelConfig = { ...config, model: 'unlisted-model' }
        if ('proxy' in entry) modelConfig = proxy
        const result = await streamChat(store, run, localModel, env, 64000, () => {}, undefined, {
          modelConfig,
          child: 'child' in entry,
        })
        // 该本地 fixture 不返回任何网页正文或真实来源。明确 URL 读取不再伪装成功。
        expect(result.status).toBe('urlOnly' in entry ? 'paused' : 'completed')
        if ('urlOnly' in entry) {
          expect(store.events('s', run.id).some((e) => e.type === 'run.completed')).toBe(false)
          const checked = store.events('s', run.id).filter((e) => e.type === 'run.delivery_checked')
          expect(checked.length).toBeGreaterThan(0)
          expect(
            checked.every((e) =>
              ['missing', 'blocked'].includes((e.data as { outcome: string }).outcome)
            )
          ).toBe(true)
        }
        expect(bodies.length).toBeGreaterThan(0)
        expect(bodies[0].enable_search).toBe(entry.expected ? true : undefined)
        expect(bodies[0].search_options).toEqual(
          entry.expected
            ? { search_strategy: 'turbo', forced_search: entry.mode === 'on' }
            : undefined
        )
        expect(bodies[0].thinking).toEqual({ type: 'enabled' })
        expect(
          bodies.every((body) => !JSON.stringify(body.tools ?? []).includes('web_search'))
        ).toBe(true)
        expect(bodies.slice(1).every((body) => body.enable_search === undefined)).toBe(true)
        expect(store.webSources('s')).toEqual([])
      } finally {
        store.close()
        await env.close()
        await rm(dir, { recursive: true, force: true })
      }
    }
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

it('glob 沿用工作区权限、敏感过滤及路径边界', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-glob-'))
  try {
    await mkdir(join(dir, 'private'))
    await writeFile(join(dir, 'one.ts'), 'one')
    await writeFile(join(dir, 'private', 'hidden.ts'), 'private')
    await writeFile(join(dir, '.env'), 'secret')
    const workspace = await Workspace.open(
      dir,
      'read-only',
      {},
      { paths: [{ pattern: 'private/**', decision: 'ask' }] }
    )
    expect((await workspace.glob('**/*.ts')).files).toEqual(['one.ts'])
    expect((await workspace.glob('**/*')).files).toEqual(['one.ts'])
    await expect(workspace.glob('../*')).rejects.toThrow()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('真实 OpenAI Responses HTTP 序列化原生搜索与 provider sources', async () => {
  let seen: unknown
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    seen = JSON.parse(Buffer.concat(chunks).toString())
    res.writeHead(200, { 'content-type': 'application/json' }).end(
      JSON.stringify({
        id: 'resp_test',
        model: 'gpt-5',
        created_at: 1,
        output: [
          {
            type: 'web_search_call',
            id: 'ws_1',
            status: 'completed',
            action: {
              type: 'search',
              query: 'example',
              sources: [{ type: 'url', url: reportedSource.url }],
            },
          },
          {
            type: 'message',
            id: 'msg_1',
            role: 'assistant',
            content: [
              {
                type: 'output_text',
                text: '示例来源',
                annotations: [
                  {
                    type: 'url_citation',
                    start_index: 0,
                    end_index: 4,
                    url: reportedSource.url,
                    title: reportedSource.title,
                  },
                ],
              },
            ],
          },
        ],
        usage: { input_tokens: 10, output_tokens: 2 },
      })
    )
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const config = {
      provider: 'openai-responses' as const,
      model: 'gpt-5',
      apiKey: 'mock',
      baseURL: 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/v1',
    }
    const result = await generateText({
      model: createModel(config),
      tools: { web_search: nativeSearchTool(config)! },
      prompt: '查资料',
      maxRetries: 0,
    })
    expect(JSON.stringify(seen)).toContain('"type":"web_search')
    expect(result.text).toBe('示例来源')
    expect(
      result.sources.some(
        (source) => source.sourceType === 'url' && source.url === reportedSource.url
      )
    ).toBe(true)
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

it('DeepSeek Chat Web Tools 扩展不是现有官方 OpenAI Compatible SDK transport 能力', async () => {
  let request: { tools?: unknown[] } = {}
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    request = JSON.parse(Buffer.concat(chunks).toString())
    res.writeHead(200, { 'content-type': 'application/json' }).end(
      JSON.stringify({
        id: 'deepseek-fixture',
        object: 'chat.completion',
        created: 1,
        model: 'deepseek-flash',
        choices: [
          {
            index: 0,
            finish_reason: 'stop',
            message: {
              role: 'assistant',
              content: '本地协议样例',
              annotations: [
                {
                  type: 'url_citation',
                  url_citation: {
                    url: reportedSource.url,
                    title: reportedSource.title,
                    start_index: 0,
                    end_index: 6,
                  },
                },
              ],
              server_tool_calls: [
                {
                  index: 0,
                  calls: [
                    {
                      index: 0,
                      id: 'srvtoolu_rl_fixture',
                      type: 'deepseek_read_url',
                      kind: 'read_link',
                      action: { type: 'read_link', url: reportedSource.url },
                      status: 'completed',
                      page: {
                        url: reportedSource.url,
                        title: reportedSource.title,
                        published_at: null,
                      },
                      signature: 'fixture-opaque-signature',
                    },
                  ],
                },
              ],
            },
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
      })
    )
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const config = {
      provider: 'compatible' as const,
      model: 'deepseek-flash',
      apiKey: 'fixture-only',
      baseURL: 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/v1',
    }
    expect(nativeSearchTool(config)).toBeUndefined()
    for (const provider of ['openai-responses', 'anthropic'] as const)
      expect(
        nativeSearchTool({
          provider,
          model: 'deepseek-flash',
          baseURL: 'https://api.deepseek.com/v1',
        })
      ).toBeUndefined()
    // 即便尝试传入另一官方 provider 的工具，当前 compatible transport 也不发送 provider 工具；
    // 服务商自定义 citations 和用于多轮上下文的 server_tool_calls/signature 不会被解析。
    const result = await generateText({
      model: createModel(config),
      prompt: '阅读链接',
      tools: { web_search: nativeSearchTool({ provider: 'openai-responses', model: 'gpt-5' })! },
    })
    expect(request.tools ?? []).toEqual([])
    expect(result.text).toBe('本地协议样例')
    expect(result.sources).toEqual([])
    expect(JSON.stringify((await result.response).messages)).not.toContain(
      'fixture-opaque-signature'
    )
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

it('官方 SDK 实际 text-end 引用持久化并按消息关联，不把检索列表或旧轮来源伪装为正文引用', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-citations-'))
  const path = join(dir, 'db.sqlite')
  const env = await openEnvironment({ AGENT_DATA_DIR: dir, AGENT_SEARCH_PROVIDER: 'native' })
  let store = new AppStore(path)
  const emitted: string[] = []
  try {
    store.ensureSession('s', 'scope')
    const run = store.start('s', '原生搜索', undefined, 'on')
    const getSource = (id: string, url: string, title: string) => ({
      type: 'source' as const,
      sourceType: 'url' as const,
      id,
      url,
      title,
    })
    const candidate = getSource('z', 'https://example.com/z', '搜索候选')
    const cited = getSource('a', 'https://example.com/a', '实际引用')
    const model = new MockLanguageModelV4({
      doStream: async () => ({
        stream: simulateReadableStream({
          chunks: [
            candidate,
            { type: 'text-start', id: 'txt' },
            { type: 'text-delta', id: 'txt', delta: '正式回答' },
            { type: 'text-end', id: 'txt', citations: [{ source: cited }] },
            cited,
            finish,
          ],
        }),
      }),
    })
    expect(
      (
        await streamChat(
          store,
          run,
          model,
          env,
          64000,
          (part) => {
            if (part.type === 'source' && part.sourceType === 'url') emitted.push(part.url)
          },
          undefined,
          { modelConfig: { provider: 'openai-responses', model: 'gpt-5' } }
        )
      ).status
    ).toBe('completed')
    expect(emitted).toEqual([candidate.url, cited.url])
    const next = store.start('s', '关闭搜索', undefined, 'off')
    expect(
      (
        await streamChat(
          store,
          next,
          new MockLanguageModelV4({ doStream: async () => reply() }),
          env,
          64000,
          () => {}
        )
      ).status
    ).toBe('completed')
    store.close()
    store = new AppStore(path)
    const groups = store.webSources('s')
    expect(groups[0].sources.map((source) => source.url)).toEqual(emitted)
    const { associateSources, visibleHistory } =
      await import('@agent-workbench/core/storage/history-projection')
    const history = associateSources(visibleHistory(store.sessionMessages('s')), groups)
    expect(history.find((entry) => entry.text === '正式回答')?.citationUrls).toEqual([cited.url])
    expect(history.find((entry) => entry.text === '已完成')?.sources).toBeUndefined()
  } finally {
    store.close()
    await env.close()
    await rm(dir, { recursive: true, force: true })
  }
})

it('同一 Run 的原生 SDK 来源按到达顺序去重，持久化重开不新增网络调用', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-multi-search-'))
  const file = join(dir, 'db.sqlite')
  const env = await openEnvironment({ AGENT_DATA_DIR: dir, AGENT_SEARCH_PROVIDER: 'native' })
  let store = new AppStore(file)
  const another = { url: 'https://example.com/another', title: '另一来源' }
  const model = new MockLanguageModelV4({
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [
          ...[reportedSource, another, reportedSource].map((x, i) => ({
            type: 'source' as const,
            sourceType: 'url' as const,
            id: 'native-' + i,
            url: x.url,
            title: x.title,
          })),
          { type: 'text-start', id: 'txt' },
          { type: 'text-delta', id: 'txt', delta: '原生搜索结果' },
          { type: 'text-end', id: 'txt' },
          finish,
        ],
      }),
    }),
  })
  try {
    store.ensureSession('s', 'scope')
    const run = store.start('s', '原生检索', undefined, 'auto')
    const urls: string[] = []
    expect(
      (
        await streamChat(
          store,
          run,
          model,
          env,
          64000,
          (part) => {
            if (part.type === 'source' && part.sourceType === 'url') urls.push(part.url)
          },
          undefined,
          { modelConfig: { provider: 'openai-responses', model: 'gpt-5' } }
        )
      ).status
    ).toBe('completed')
    expect(urls).toEqual([reportedSource.url, another.url])
    expect(model.doStreamCalls).toHaveLength(1)
    store.close()
    store = new AppStore(file)
    expect(store.webSources('s')[0].sources.map((item) => item.url)).toEqual(urls)
    expect(model.doStreamCalls).toHaveLength(1)
    const { numberedSources, withLiveSources } = await import('../apps/web/lib/search-sources.ts')
    const one = { role: 'sources', text: '来源', sources: [reportedSource] }
    const two = { role: 'sources', text: '来源', sources: [another] }
    const answer = { role: 'assistant', text: '事实' }
    expect(withLiveSources([one, answer])[0].sources?.[0].url).toBe(urls[0])
    expect(withLiveSources([one, answer, two])[0].sources?.map((item) => item.url)).toEqual(urls)
    expect(numberedSources([reportedSource, reportedSource])).toEqual([reportedSource])
  } finally {
    store.close()
    await env.close()
    await rm(dir, { recursive: true, force: true })
  }
})

it('网页读取逐跳重新解析，返回真实 Markdown/截断标记并限制正文及 DNS 取消', async () => {
  const hosts: string[] = []
  const visited: string[] = []
  const result = await fetchWeb('https://example.com/source', undefined, {
    resolve: async (hostname) => {
      hosts.push(hostname)
      return [{ address: '8.8.8.8', family: 4 }]
    },
    fetcher: async (input, init) => {
      visited.push(String(input))
      expect(init?.redirect).toBe('manual')
      expect(init?.signal).toBeInstanceOf(AbortSignal)
      if (visited.length === 1)
        return new Response(null, {
          status: 302,
          headers: { location: 'https://other.example.org/article' },
        })
      return new Response('真实正文\n' + 'x'.repeat(17000), {
        headers: { 'content-type': 'text/markdown' },
      })
    },
  })
  expect(hosts).toEqual(['example.com', 'other.example.org'])
  expect(visited).toEqual(['https://example.com/source', 'https://other.example.org/article'])
  expect(result).toMatchObject({
    url: 'https://other.example.org/article',
    truncated: true,
    untrusted: true,
  })
  expect(result.content).toHaveLength(16000)
  expect(result.content).toContain('真实正文')
  const ctl = new AbortController()
  setTimeout(() => ctl.abort(), 15)
  await expect(
    fetchWeb('https://example.com/source', ctl.signal, {
      resolve: () => new Promise(() => {}),
      fetcher: async () => {
        throw Error('取消后不应连接')
      },
    })
  ).rejects.toThrow('取消')
  await expect(
    fetchWeb('https://example.com/source', undefined, {
      resolve: async () => [{ address: '8.8.8.8', family: 4 }],
      fetcher: async () =>
        new Response('x'.repeat(1024 * 1024 + 1), { headers: { 'content-type': 'text/plain' } }),
    })
  ).rejects.toThrow('大小限制')
})

it('同一 Run 内部续写标记不切断原回答与实际来源的历史关联', async () => {
  const store = new AppStore()
  try {
    store.ensureSession('s', 'scope')
    const run = store.start('s', '真实问题', undefined, 'on')
    store.recordWebSource(run.id, reportedSource)
    store.recordWebCitation(run.id, '截断前文字', [reportedSource.url])
    store.complete(run, [
      ...run.messages,
      { role: 'assistant', content: '截断前文字' },
      { role: 'user', content: '[Workbench 续写] 继续回答' },
      { role: 'assistant', content: '续写后文字' },
    ])
    const groups = store.webSources('s')
    expect(groups[0].afterUser).toBe(run.messages.length - 1)
    const { associateSources, visibleHistory } =
      await import('@agent-workbench/core/storage/history-projection')
    const history = associateSources(visibleHistory(store.sessionMessages('s')), groups)
    expect(history.find((entry) => entry.text === '截断前文字')).toMatchObject({
      sources: [reportedSource],
      citationUrls: [reportedSource.url],
      showSources: false,
    })
    expect(history.find((entry) => entry.text === '续写后文字')).toMatchObject({
      sources: [reportedSource],
      citationUrls: [],
      showSources: true,
    })
  } finally {
    store.close()
  }
})

it('内置公网读取按真实定义默认允许，显式 ask/deny 与路径限制仍优先；未注册及仿冒工具不获得默认权限', async () => {
  const env = await openEnvironment({})
  try {
    for (const name of ['web_fetch']) {
      expect(permission(name, env.tools, {})).toBe('allow')
      expect(permission(name, env.tools, { tools: { '*': 'ask' } })).toBe('ask')
      expect(permission(name, env.tools, { tools: { [name]: 'deny' } })).toBe('deny')
      expect(
        permission(name, env.tools, { paths: [{ pattern: 'private/**', decision: 'deny' }] })
      ).toBe('deny')
      expect(permission(name, {}, {})).toBe('deny')
      expect(permission(name, { [name]: tool({ inputSchema: z.object({}) }) }, {})).toBe('ask')
    }
    const deny = await openEnvironment({
      AGENT_SEARCH_PROVIDER: 'native',
      AGENT_PERMISSIONS: JSON.stringify({ tools: { web_search: 'deny' } }),
    })
    const store = new AppStore()
    try {
      store.ensureSession('denied', 'scope')
      const run = store.start('denied', '检查工具', undefined, 'on')
      const model = new MockLanguageModelV4({ doStream: async () => reply() })
      expect(
        (
          await streamChat(store, run, model, deny, 64000, () => {}, undefined, {
            modelConfig: { provider: 'openai-responses', model: 'gpt-5' },
          })
        ).status
      ).toBe('completed')
      expect(JSON.stringify(model.doStreamCalls[0].tools)).not.toContain('web_search')
    } finally {
      store.close()
      await deny.close()
    }
  } finally {
    await env.close()
  }
})
it('Auto 精确 URL 失败不产生审批，不抓猜测的路径或重复 URL，SSRF 私网同样拒绝', async () => {
  const env = await openEnvironment({})
  const store = new AppStore()
  const url = 'https://8.8.8.8/1/047/749.htm'
  const attempted: string[] = []
  const originalFetch = globalThis.fetch
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const uri = String(input)
    if (uri.startsWith('https://8.8.8.8/')) {
      attempted.push(uri)
      expect(init?.redirect).toBe('manual')
      return new Response('untrusted server response', { status: 404 })
    }
    return originalFetch(input, init)
  })
  const calls = [url, 'https://8.8.8.8/0/749/749.htm', url, 'http://127.0.0.1/']
  const model = new MockLanguageModelV4({
    doStream: [
      ...calls.map((value, index) => ({
        stream: simulateReadableStream({
          chunks: [
            {
              type: 'tool-call' as const,
              toolCallId: 'fetch-' + index,
              toolName: 'web_fetch',
              input: JSON.stringify({ url: value }),
            },
            {
              type: 'finish' as const,
              finishReason: { unified: 'tool-calls' as const, raw: 'tool_calls' },
              usage,
            },
          ],
        }),
      })),
      reply(),
    ],
  })
  try {
    store.ensureSession('s', 'scope')
    const run = store.start(
      's',
      [
        { type: 'text', text: '请阅读 [' + '文章](' + url + ')，' },
        { type: 'text', text: url + '. 并总结' },
      ],
      undefined,
      'auto',
      {
        chatMode: 'chat',
      }
    )
    expect((await streamChat(store, run, model, env, 64000, () => {})).status).toBe('completed')
    expect(store.pending(run.id)).toHaveLength(0)
    expect(attempted).toEqual([url])
    const history = JSON.stringify(store.history('s'))
    expect(history).toContain('HTTP 404')
    expect(history).toContain('不读取猜测的网址')
    expect(history).toContain('本轮已尝试读取该网址')
    expect(history).toContain('拒绝非公网地址')
    expect(history).not.toContain('untrusted server response')
    expect(store.webRunSources(run.id)).toHaveLength(0)
    const events = store.events('s', run.id).filter((event) => event.type === 'web.fetch.attempt')
    expect(events).toHaveLength(1)
    expect(JSON.stringify(events)).not.toContain(url)
    expect(JSON.stringify(model.doStreamCalls[0].prompt)).toContain('失败明确说明真实状态')
  } finally {
    vi.unstubAllGlobals()
    store.close()
    await env.close()
  }
})

it('真实隔离 HTML Worker 保留正文、实体、相对链接及畸形 HTML 的正常提取，不执行网页代码', async () => {
  const response = await fetchWeb('https://example.com/path/article', undefined, {
    resolve: async () => [{ address: '8.8.8.8', family: 4 }],
    fetcher: async () =>
      new Response(
        '<html><head><title>中文 &amp; English</title></head><body><article><h1>实际正文</h1>' +
          '<p>测试正文 &lt;安全&gt; &#x1F600;，包含正常的 HTML 内容与实体，作为真实解析器兼容性验证。' +
          '<p><a href="../ref?q=a&amp;b=c">相对链接</a><a href="javascript:alert(1)">无效链接</a>' +
          '<a href="https://user:password@example.com/">凭据链接</a>' +
          '<script>throw Error("不应执行")</script><iframe src="https://tracker.example/">不应读取</iframe>' +
          '<svg><text>不应呈现SVG内容</text></svg><img src="https://tracker.example/a"></article></body></html>',
        { headers: { 'content-type': 'text/html' } }
      ),
  })
  expect(response).toMatchObject({
    url: 'https://example.com/path/article',
    untrusted: true,
    truncated: false,
  })
  expect(response.title).toContain('中文 & English')
  expect(response.content).toContain('测试正文')
  expect(response.content).toContain('😀')
  expect(response.content).toContain('https://example.com/ref?q=a&b=c')
  expect(response.content).not.toMatch(
    /javascript:|user:password|不应执行|tracker\.example|不应呈现SVG内容/
  )
})

it('HTML 结构过深或节点过多时拒绝，之后仍可正常读取；纯文本截取不占解析线程', async () => {
  const fixture = (body: string, contentType = 'text/html') => ({
    resolve: async () => [{ address: '8.8.8.8', family: 4 }],
    fetcher: async () => new Response(body, { headers: { 'content-type': contentType } }),
  })
  const url = 'https://example.com/article'
  const deep =
    '<html><body>' + '<div>'.repeat(300) + '正常正文' + '</div>'.repeat(300) + '</body></html>'
  await expect(fetchWeb(url, undefined, fixture(deep))).rejects.toThrow('网页结构超过安全解析限制')
  const wide = '<html><body>' + '<span>文本</span>'.repeat(12000) + '</body></html>'
  await expect(fetchWeb(url, undefined, fixture(wide))).rejects.toThrow('网页结构超过安全解析限制')
  await expect(
    fetchWeb(url, undefined, fixture('<html><body><p>正常内容</p></body></html>'))
  ).resolves.toMatchObject({ content: '正常内容' })
  await expect(fetchWeb(url, undefined, fixture('普通文本', 'text/plain'))).resolves.toMatchObject({
    content: '普通文本',
  })
})

it('真实 HTML Worker 受并发限制，取消、超时后实际退出并释放槽位，主线程仍能响应', async () => {
  const url = 'https://example.com/article'
  const body =
    '<html><body><article>' +
    Array.from(
      { length: 75 },
      (_, i) =>
        '<div>'.repeat(70) +
        '<p>正常文段编号' +
        i +
        '，描述普通文档内容。</p>' +
        '</div>'.repeat(70)
    ).join('') +
    '</article></body></html>'
  const fixture = (text = body, kind = 'text/html') => ({
    resolve: async () => [{ address: '8.8.8.8', family: 4 }],
    fetcher: async () => new Response(text, { headers: { 'content-type': kind } }),
  })
  // 两个同步启动的真实 Worker 占据全部并发槽，不需要依赖机器的调度速度。
  const ctlA = new AbortController(),
    ctlB = new AbortController()
  const first = extractPage(body, url, 'text/html', ctlA.signal).catch((error: unknown) => error)
  const second = extractPage(body, url, 'text/html', ctlB.signal).catch((error: unknown) => error)
  try {
    await expect(fetchWeb(url, undefined, fixture())).rejects.toThrow('网页解析正在繁忙')
    await expect(
      fetchWeb(url, undefined, fixture('其他请求可响应', 'text/plain'))
    ).resolves.toMatchObject({ content: '其他请求可响应' })
    await new Promise<void>((resolve) => setTimeout(resolve, 10))
  } finally {
    ctlA.abort()
    ctlB.abort()
    // 等待实际 Worker 终止（不是只拒绝 Promise）。
    expect(await first).toMatchObject({ message: '网页读取已取消或超时' })
    expect(await second).toMatchObject({ message: '网页读取已取消或超时' })
  }
  const ctl = new AbortController()
  const cancelled = fetchWeb(url, ctl.signal, fixture()).catch((error: unknown) => error)
  setTimeout(() => ctl.abort(), 60)
  expect(await cancelled).toMatchObject({ message: '网页读取已取消' })
  // 真实 timer + 真实 Worker；缩短本地测试 deadline，不 mock worker/timer。
  await expect(fetchWeb(url, undefined, { ...fixture(), parseTimeoutMs: 10 })).rejects.toThrow(
    '网页解析超时'
  )
  const normal = '<html><body><p>恢复成功</p></body></html>'
  await expect(
    Promise.all([
      fetchWeb(url, undefined, fixture(normal)),
      fetchWeb(url, undefined, fixture(normal)),
    ])
  ).resolves.toMatchObject([{ content: '恢复成功' }, { content: '恢复成功' }])
}, 15000)

it('真实 Responses SDK：引用关联并非原文读取，普通搜索与核实需求分别验收', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-source-evidence-'))
  const provider = await startWebModel(),
    store = new AppStore()
  const env = await openEnvironment({ AGENT_DATA_DIR: dir, AGENT_SEARCH_PROVIDER: 'native' })
  try {
    const config = {
      provider: 'openai-responses' as const,
      model: 'gpt-5',
      baseURL: provider.url,
      apiKey: 'fixture-only',
    }
    for (const [i, question] of [
      '联网搜索小米汽车公开来源',
      '联网核实小米汽车真实事实并注明原文证据',
      '读取 https://example.com/source 原文并核实',
      '联网搜索软件验证机制',
    ].entries()) {
      const session = 'evidence' + i
      store.ensureSession(session, 'scope')
      const run = store.start(session, question, undefined, 'on', { chatMode: 'agent' })
      const result = await streamChat(
        store,
        run,
        createModel(config),
        env,
        64000,
        () => {},
        undefined,
        { modelConfig: config }
      )
      const ordinary = i === 0 || i === 3
      expect(result.status).toBe(ordinary ? 'completed' : 'paused')
      const delivery = store.listRuns(session)[0].delivery
      expect(delivery).toMatchObject({
        category: 'online',
        outcome: ordinary ? 'verified' : 'blocked',
        sourceEvidence: 'citation',
      })
      expect(store.webRunSources(run.id)).toHaveLength(2)
      expect(store.events(session, run.id).some((e) => e.type === 'web.citation')).toBe(true)
      expect(store.events(session, run.id).some((e) => e.type === 'tool.execution.started')).toBe(
        false
      )
      expect(store.modelCalls(session)).toHaveLength(1)
    }
  } finally {
    store.close()
    await env.close()
    await provider.close()
    await rm(dir, { recursive: true, force: true })
  }
})

it('仅来源候选可供搜索，关闭联网的偶然来源不能使执行需求完成', async () => {
  const env = await openEnvironment({})
  const store = new AppStore()
  try {
    for (const mode of ['on', 'off'] as const) {
      store.ensureSession(mode, 'scope')
      const run = store.start(mode, '联网搜索公开来源', undefined, mode)
      const model = new MockLanguageModelV4({
        doStream: async () => ({
          stream: simulateReadableStream({
            chunks: [
              {
                type: 'source',
                sourceType: 'url',
                id: 'candidate',
                url: reportedSource.url,
                title: reportedSource.title,
              },
              { type: 'text-start', id: 'text' },
              { type: 'text-delta', id: 'text', delta: '已提供来源' },
              { type: 'text-end', id: 'text' },
              finish,
            ],
          }),
        }),
      })
      const result = await streamChat(store, run, model, env, 64000, () => {})
      expect(result.status).toBe(mode === 'on' ? 'completed' : 'paused')
      expect(store.listRuns(mode)[0].delivery).toMatchObject({
        category: 'online',
        sourceEvidence: 'source',
        outcome: mode === 'on' ? 'verified' : 'blocked',
      })
      expect(store.webRunSources(run.id)).toHaveLength(1)
      expect(store.modelCalls(mode)).toHaveLength(1)
    }
  } finally {
    store.close()
    await env.close()
  }
})
