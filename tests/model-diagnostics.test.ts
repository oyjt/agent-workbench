import { expect, it } from 'vitest'
import { Hono } from 'hono'
import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { inflateSync } from 'node:zlib'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mountChat } from '../apps/server/src/chat.ts'
import { AppStore } from '@agent-workbench/core/storage/index'
import {
  diagnosticProbeSchema,
  type DiagnosticResult,
  type Settings,
} from '@agent-workbench/protocol/api'
import { startWebModel } from './fixtures/web-model.ts'
import { diagnoseModel } from '../apps/server/src/model-diagnostics.ts'
import type { ModelProfile } from '@agent-workbench/core/config/index'

async function fixture() {
  const requests: Record<string, unknown>[] = []
  let slow = false,
    omitUsage = false,
    partialUsage = false,
    zeroOutput = false,
    error: { status: number; type: string } | undefined
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(Buffer.from(c))
    const body = JSON.parse(Buffer.concat(chunks).toString())
    requests.push(body)
    if (slow) await new Promise((r) => setTimeout(r, 250))
    if (error) {
      res.writeHead(error.status, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          error: { message: 'DO_NOT_LEAK_SECRET', type: error.type },
        })
      )
      return
    }
    const usage = omitUsage
      ? {}
      : {
          usage: partialUsage
            ? { prompt_tokens: 4 }
            : {
                prompt_tokens: 4,
                completion_tokens: zeroOutput ? 0 : 2,
                total_tokens: zeroOutput ? 4 : 6,
              },
        }
    const standard = { id: 'probe', object: 'chat.completion', created: 1, model: 'fixture' }
    const prompt = JSON.stringify(body.messages)
    if (body.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      for (const [delta, finish] of [
        [{ role: 'assistant' }, null],
        [{ content: 'Hello' }, null],
        [{ content: ' world' }, null],
        [{}, 'stop'],
      ])
        res.write(
          'data: ' +
            JSON.stringify({
              ...standard,
              object: 'chat.completion.chunk',
              choices: [{ index: 0, delta, finish_reason: finish }],
            }) +
            '\n\n'
        )
      if (!omitUsage)
        res.write(
          'data: ' +
            JSON.stringify({
              ...standard,
              object: 'chat.completion.chunk',
              choices: [],
              ...usage,
            }) +
            '\n\n'
        )
      res.end('data: [DONE]\n\n')
      return
    }
    if (body.tools?.[0]?.function?.name === 'diagnostic_echo') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          ...standard,
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [
                  {
                    id: 'probe',
                    type: 'function',
                    function: { name: 'diagnostic_echo', arguments: '{"code":"awb-check"}' },
                  },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
          ...usage,
        })
      )
      return
    }
    let content = 'OK'
    let reasoning_content: string | undefined
    if (prompt.includes('Calculate 19')) {
      content = '437'
      reasoning_content = '19 * 23 = 437'
    }
    if (prompt.includes('integer sum')) content = '{"answer":5}'
    if (prompt.includes('solid color')) {
      const part = body.messages
        .at(-1)
        .content.find((p: { type: string }) => p.type === 'image_url')
      const image = Buffer.from(part.image_url.url.split(',')[1], 'base64')
      let offset = 8,
        pixels = Buffer.alloc(0)
      while (offset < image.length) {
        const len = image.readUInt32BE(offset),
          type = image.toString('ascii', offset + 4, offset + 8)
        if (type === 'IDAT')
          pixels = Buffer.concat([pixels, image.subarray(offset + 8, offset + 8 + len)])
        offset += len + 12
      }
      const [filter, r, g, b] = inflateSync(pixels)
      expect(filter).toBe(0)
      content = r && g ? 'yellow' : r ? 'red' : g ? 'green' : b ? 'blue' : 'unknown'
    }
    // 响应的普通文本链接不应被当作供应商来源证据。
    if (body.enable_search) content = 'https://nodejs.org'
    res.writeHead(200, { 'content-type': 'application/json' }).end(
      JSON.stringify({
        ...standard,
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content, reasoning_content },
            finish_reason: 'stop',
          },
        ],
        ...usage,
      })
    )
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    requests,
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    slow: () => {
      slow = true
    },
    noUsage: () => {
      omitUsage = true
    },
    partialUsage: () => {
      partialUsage = true
    },
    zeroOutput: () => {
      zeroOutput = true
    },
    setError: (status = 400, type = 'invalid_request_error') => {
      error = { status, type }
    },
    close: async () => {
      server.closeAllConnections()
      await new Promise<void>((r) => server.close(() => r()))
    },
  }
}
it('实际 Hono/HTTP/SDK：明确确认与版本校验、真实八类诊断、并发锁、未知及敏感错误不泄露', async () => {
  const model = await fixture(),
    dir = await mkdtemp(join(tmpdir(), 'aw-diagnose-'))
  const old = process.env
  process.env = {
    ...old,
    AGENT_DATA_DIR: dir,
    AGENT_PROFILES_FILE: join(dir, 'models.json'),
    AGENT_WORKSPACES_FILE: '',
    AGENT_PROFILE: '',
    AGENT_PRESET: 'general',
    AGENT_WORKSPACE: '',
    AGENT_WORKSPACE_MODE: 'off',
    AGENT_WORKSPACE_ID: '',
    AGENT_MCP_CONFIG: '',
    AGENT_SKILLS_DIR: '',
    AGENT_PERMISSIONS: '{"tools":{"web_search":"allow"}}',
    AGENT_SEARCH_PROVIDER: 'native',
    AGENT_SEARCH_MODE: 'auto',
    AW_DIAGNOSTIC_KEY: 'DO_NOT_LEAK_SECRET',
  }
  const profile = {
    id: 'relay',
    label: 'relay test',
    provider: 'compatible',
    model: 'deepseek-flash-1214',
    baseURL: model.url,
    apiKeyEnv: 'AW_DIAGNOSTIC_KEY',
    supportsImages: true,
    reasoning: { style: 'deepseek', levels: ['none', 'high'] },
  }
  const profiles = { default: 'relay', profiles: [profile] }
  await writeFile(process.env.AGENT_PROFILES_FILE!, JSON.stringify(profiles))
  const store = new AppStore(),
    app = new Hono()
  app.onError((_, c) => c.json({ error: 'invalid' }, 400))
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
  const route = '/api/settings/models/relay/diagnose'
  try {
    web = await mountChat(app, store)
    const settings = (await (await request('/api/settings')).json()) as Settings
    const revision = settings.diagnosticRevision!
    const selected = [...diagnosticProbeSchema.options]
    expect((await request(route, { confirmed: false, revision, probes: selected })).status).toBe(
      400
    )
    expect(
      (
        await request(route, {
          confirmed: true,
          revision,
          probes: selected,
          url: 'https://evil.test',
        })
      ).status
    ).toBe(400)
    expect(
      (await request(route, { confirmed: true, revision, probes: ['connection', 'connection'] }))
        .status
    ).toBe(400)
    expect(
      (
        await request('/api/settings/models/unknown/diagnose', {
          confirmed: true,
          revision,
          probes: selected,
        })
      ).status
    ).toBe(404)
    expect(model.requests).toHaveLength(0)
    const response = await request(route, { confirmed: true, revision, probes: selected })
    expect(response.status).toBe(200)
    const result = (await response.json()) as DiagnosticResult
    expect(result.requests).toBe(7)
    expect(model.requests).toHaveLength(7)
    expect(result.rows.map((r) => [r.probe, r.status])).toEqual([
      ['connection', 'verified'],
      ['streaming', 'verified'],
      ['tools', 'verified'],
      ['reasoning', 'verified'],
      ['vision', 'verified'],
      ['structured', 'verified'],
      ['native-search', 'unknown'],
      ['usage', 'verified'],
    ])
    expect(result.rows.find((r) => r.probe === 'native-search')?.declaration).toBe(
      'protocol-candidate'
    )
    expect(model.requests.at(-1)).toMatchObject({ enable_search: true })
    expect(model.requests.every((r) => Number(r.max_tokens) <= 512)).toBe(true)
    expect(
      model.requests
        .filter((r) => r.tools)
        .flatMap((r) => (r.tools as { function?: { name: string } }[]).map((t) => t.function?.name))
    ).toEqual(['diagnostic_echo'])
    expect(model.requests.some((r) => r.thinking)).toBe(true)
    expect(result.usage.reportedCalls).toBe(7)
    expect(result.usage.totalTokens).toBe(42)
    expect(store.listSessionOverview('')).toEqual([])
    expect(JSON.stringify(result)).not.toContain('DO_NOT_LEAK_SECRET')
    const session = (await (await request('/api/sessions', { profile: 'relay' })).json()) as {
      id: string
    }
    model.slow()
    const first = request(route, { confirmed: true, revision, probes: ['connection'] })
    await expect.poll(() => model.requests.length).toBe(8)
    expect(
      (await request(route, { confirmed: true, revision, probes: ['connection'] })).status
    ).toBe(409)
    expect((await request('/api/settings/models', profiles)).status).toBe(400)
    expect(
      (
        await request('/api/sessions/' + session.id + '/chat', {
          action: 'send',
          text: '不得并发调用',
        })
      ).status
    ).toBe(503)
    expect(store.listRuns(session.id)).toEqual([])

    await first
    expect((await request('/api/settings/search', { provider: 'none', mode: 'off' })).ok).toBe(true)
    expect(
      (await request(route, { confirmed: true, revision, probes: ['connection'] })).status
    ).toBe(409)
    const updated = ((await (await request('/api/settings')).json()) as Settings)
      .diagnosticRevision!
    const blocked = (await (
      await request(route, { confirmed: true, revision: updated, probes: ['native-search'] })
    ).json()) as DiagnosticResult
    expect(blocked.requests).toBe(0)
    expect(blocked.rows.find((r) => r.probe === 'native-search')?.status).toBe('blocked')
    model.noUsage()
    const unknown = (await (
      await request(route, { confirmed: true, revision: updated, probes: ['connection'] })
    ).json()) as DiagnosticResult
    expect(unknown.usage).toEqual({
      reportedCalls: 0,
      inputTokens: null,
      outputTokens: null,
      totalTokens: null,
    })
    model.setError()
    const failed = (await (
      await request(route, { confirmed: true, revision: updated, probes: ['connection'] })
    ).json()) as DiagnosticResult
    expect(failed.rows[0].status).toBe('error')
    expect(JSON.stringify(failed)).not.toContain('DO_NOT_LEAK_SECRET')
  } finally {
    await web?.close()
    if (!web) store.close()
    process.env = old
    await model.close()
    await rm(dir, { recursive: true, force: true })
  }
})
it('真实诊断逐次预算：未知或部分用量、明确拒绝及预算耗尽停止余下探针', async () => {
  const scenarios: {
    setup: (server: Awaited<ReturnType<typeof fixture>>) => void
    tokens: number
    expected?: RegExp
    total: number | null
    input: number | null
    provider?: 'openai' | 'compatible'
    output?: number
  }[] = [
    {
      setup: (server: Awaited<ReturnType<typeof fixture>>) => server.noUsage(),
      tokens: 100,
      expected: /用量.*无法/,
      total: null,
      input: null,
    },
    {
      setup: (server: Awaited<ReturnType<typeof fixture>>) => server.partialUsage(),
      tokens: 100,
      expected: /用量.*无法/,
      total: null,
      input: 4,
    },
    {
      setup: (server: Awaited<ReturnType<typeof fixture>>) =>
        server.setError(401, 'invalid_api_key'),
      tokens: 100,
      expected: /认证/,
      total: null,
      input: null,
    },
    {
      setup: (server: Awaited<ReturnType<typeof fixture>>) =>
        server.setError(402, 'insufficient_balance'),
      tokens: 100,
      expected: /余额|配额/,
      total: null,
      input: null,
    },
    {
      setup: (server: Awaited<ReturnType<typeof fixture>>) =>
        server.setError(429, 'insufficient_quota'),
      tokens: 100,
      expected: /余额|配额/,
      total: null,
      input: null,
    },
    {
      setup: (server: Awaited<ReturnType<typeof fixture>>) =>
        server.setError(429, 'rate_limit_exceeded'),
      tokens: 100,
      expected: /限流/,
      total: null,
      input: null,
    },
    {
      setup: (server) => server.partialUsage(),
      provider: 'openai',
      tokens: 100,
      expected: /用量.*无法/,
      total: null,
      input: 4,
    },
    { setup: () => {}, tokens: 5, expected: /预算/, total: 6, input: 4 },
    { setup: (server) => server.zeroOutput(), tokens: 100, total: 8, input: 8, output: 0 },
  ]
  for (const scenario of scenarios) {
    const server = await fixture()
    try {
      scenario.setup(server)
      const result = await diagnoseModel(
        {
          id: 'direct',
          label: 'Direct',
          available: true,
          explicit: true,
          config: {
            provider: scenario.provider ?? 'compatible',
            model: 'fixture',
            baseURL: server.url,
            apiKey: 'fixture',
          },
        },
        ['connection', 'streaming'],
        {
          nativeAllowed: false,
          timeout: 5000,
          tokens: scenario.tokens,
          output: 100,
          signal: new AbortController().signal,
        }
      )
      expect(server.requests, JSON.stringify(result)).toHaveLength(scenario.expected ? 1 : 2)
      expect(result.requests).toBe(scenario.expected ? 1 : 2)
      if (scenario.expected)
        expect(result.rows[1]).toMatchObject({
          status: 'not-run',
          detail: expect.stringMatching(scenario.expected),
        })
      else expect(result.rows[1].status).toBe('verified')
      if (scenario.output !== undefined) expect(result.usage.outputTokens).toBe(scenario.output)
      expect(result.usage.inputTokens).toBe(scenario.input)
      expect(result.usage.totalTokens).toBe(scenario.total)
      expect(JSON.stringify(result)).not.toContain('DO_NOT_LEAK_SECRET')
    } finally {
      await server.close()
    }
  }
})

it('真实请求取消或超时，不继续剩余探针', async () => {
  const server = await fixture()
  const profile: ModelProfile = {
    id: 'direct',
    label: 'Direct',
    available: true,
    explicit: true,
    config: { provider: 'compatible', model: 'fixture', baseURL: server.url, apiKey: 'fixture' },
  }
  try {
    server.slow()
    const result = await diagnoseModel(profile, ['connection', 'streaming'], {
      nativeAllowed: false,
      timeout: 70,
      tokens: 1000,
      output: 100,
      signal: new AbortController().signal,
    })
    expect(result.requests).toBe(1)
    expect(result.rows[0].status).toBe('error')
    expect(result.rows[1].status).toBe('not-run')
  } finally {
    await server.close()
  }
})

it('官方 Responses 原生搜索只有实际 SDK 来源才通过', async () => {
  const server = await startWebModel()
  try {
    const profile: ModelProfile = {
      id: 'native',
      label: 'Native',
      available: true,
      explicit: true,
      config: {
        provider: 'openai-responses',
        model: 'gpt-5',
        baseURL: server.url,
        apiKey: 'fixture',
      },
    }
    const result = await diagnoseModel(profile, ['native-search'], {
      nativeAllowed: true,
      timeout: 10000,
      tokens: 1000,
      output: 128,
      signal: new AbortController().signal,
    })
    expect(result.rows.find((r) => r.probe === 'native-search')).toMatchObject({
      status: 'verified',
      declaration: 'protocol-candidate',
    })
    expect(result.requests).toBe(1)
  } finally {
    await server.close()
  }
})
