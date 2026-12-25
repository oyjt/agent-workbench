import { it, expect } from 'vitest'
import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MockLanguageModelV4 } from 'ai/test'
import { simulateReadableStream, generateText } from 'ai'
import { AppStore } from '@agent-workbench/core/storage/index'
import { openEnvironment } from '@agent-workbench/core/agent/environment'
import { streamChat } from '@agent-workbench/core/agent/chat'
import { nativeSearchTool, createModel } from '@agent-workbench/core/providers/index'
import { permission } from '@agent-workbench/core/policy/index'
import { Workspace } from '@agent-workbench/core/workspace/index'
import { boundedBody, searchWeb } from '@agent-workbench/core/tools/web-search'
import {
  extractPage,
  fetchWeb,
  publicAddress,
  publicAddresses,
  publicUrl,
} from '@agent-workbench/core/tools/web-fetch'
import type { SearchSettings } from '@agent-workbench/protocol/search'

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
async function mockSearch() {
  let calls = 0
  const server = createServer((req, res) => {
    calls++
    if (!req.url?.startsWith('/search?')) {
      res.writeHead(404).end()
      return
    }
    const query = new URL(req.url!, 'http://localhost').searchParams.get('q')
    if (query === 'error') {
      res.writeHead(503).end('raw secret')
      return
    }
    if (query === 'cancel') return
    if (query === 'redirect') {
      res.writeHead(302, { location: 'http://127.0.0.1/other' }).end()
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end(
      JSON.stringify({
        results: [
          { url: reportedSource.url, title: reportedSource.title, content: reportedSource.snippet },
          { url: 'javascript:alert(1)', title: 'unsafe' },
          { url: reportedSource.url, title: 'duplicate' },
        ],
      })
    )
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const settings: SearchSettings = {
    provider: 'searxng',
    mode: 'auto',
    endpoint: 'http://127.0.0.1:' + (server.address() as AddressInfo).port,
  }
  return {
    settings,
    calls: () => calls,
    close: async () => {
      server.closeAllConnections()
      await new Promise<void>((r) => server.close(() => r()))
    },
  }
}
it('真实 SearXNG HTTP、去重、失败与取消；Tavily 使用固定 URL/服务端密钥', async () => {
  const mock = await mockSearch()
  try {
    expect((await searchWeb(mock.settings, {}, 'hello')).sources).toEqual([reportedSource])
    await expect(searchWeb(mock.settings, {}, 'error')).rejects.toThrow('HTTP 503')
    await expect(searchWeb(mock.settings, {}, 'redirect')).rejects.toThrow('连接失败')
    const ctl = new AbortController()
    setTimeout(() => ctl.abort(), 30)
    await expect(searchWeb(mock.settings, {}, 'cancel', ctl.signal)).rejects.toThrow('取消')
    await expect(searchWeb(mock.settings, {}, 'cancel', undefined, fetch, 20)).rejects.toThrow(
      '超时'
    )
    const tavily = await searchWeb(
      { provider: 'tavily', mode: 'auto', apiKeyEnv: 'TAVILY_KEY' },
      { TAVILY_KEY: 'test-only' },
      'check',
      undefined,
      async (url, init) => {
        expect(url).toBe('https://api.tavily.com/search')
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer test-only')
        expect(init?.redirect).toBe('error')
        expect(JSON.parse(String(init?.body)).query).toBe('check')
        return Response.json({
          results: [
            {
              title: reportedSource.title,
              url: reportedSource.url,
              content: reportedSource.snippet,
            },
          ],
        })
      }
    )
    expect(tavily.sources).toEqual([reportedSource])
    expect(JSON.stringify(tavily)).not.toContain('test-only')
    await expect(boundedBody(new Response('x'.repeat(100)), 50)).rejects.toThrow('大小限制')
  } finally {
    await mock.close()
  }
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
  const result = extractPage(
    '<html><head><title>示例</title></head><body><article><h1>标题</h1><p>这里是公开文章正文，详细描述一项功能的设计及实现。</p><a href="/reference">参考链接</a><script>evil()</script><img src="https://tracker.example/1"></article></body></html>',
    'https://example.com/',
    'text/html'
  )
  expect(result.content).toContain('公开文章正文')
  expect(result.content).toContain('https://example.com/reference')
  expect(result.content).not.toContain('evil()')
  expect(result.content).not.toContain('tracker')
})
it('搜索审批拒绝零网络请求、允许后返回统一来源，SQLite 重开保留模式及来源；off 不启用工具', async () => {
  const mock = await mockSearch()
  const dir = await mkdtemp(join(tmpdir(), 'aw-search-test-')),
    path = join(dir, 'db.sqlite')
  const env = await openEnvironment({
    AGENT_DATA_DIR: dir,
    AGENT_SEARCH_PROVIDER: 'searxng',
    AGENT_SEARXNG_URL: mock.settings.endpoint,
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
                toolName: 'web_search',
                input: JSON.stringify({ query: 'hello' }),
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
    expect(mock.calls()).toBe(0)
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
    expect(mock.calls()).toBe(0)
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
    expect(mock.calls()).toBe(1)
    expect(store.webSources('s').flatMap((x) => x.sources)).toContainEqual(reportedSource)
    run = store.start('s', '关闭搜索', undefined, 'off')
    const model = new MockLanguageModelV4({ doStream: async () => reply() })
    expect((await streamChat(store, run, model, env, 64000, () => {})).status).toBe('completed')
    expect(JSON.stringify(model.doStreamCalls[0].tools)).not.toContain('web_search')
    expect(JSON.stringify(model.doStreamCalls[0].tools)).not.toContain('web_fetch')
  } finally {
    store.close()
    await env.close()
    await mock.close()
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
      ).toBe('completed')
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
