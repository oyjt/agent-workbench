import { expect, it, vi } from 'vitest'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import type { AddressInfo } from 'node:net'
import { openMcp, McpStartup } from '@agent-workbench/core/mcp/index'
import { McpRegistry } from '@agent-workbench/core/mcp/registry'
import { ManagedInstallations } from '../packages/core/src/config/managed-tools.ts'
import { McpOAuth, readMcpOAuthToken } from '../packages/core/src/mcp/oauth.ts'
import { Hono } from 'hono'
import { mountChat } from '../apps/server/src/chat.ts'
import { AppStore } from '@agent-workbench/core/storage/index'
import type { McpReferenceItem } from '@agent-workbench/protocol/search'
import { startWebModel } from './fixtures/web-model.ts'
import { publicMcpUrl } from '../packages/core/src/mcp/network.ts'

it('真实 stdio MCP 协商、文本引用、参数与工作区约束，元数据连接不能读取', async () => {
  const config = {
    name: 'reference',
    transport: 'stdio' as const,
    command: process.execPath,
    args: [fileURLToPath(new URL('./fixtures/reference-mcp.ts', import.meta.url))],
    env: {},
    workspace: 'trusted',
  }
  const excluded = await openMcp(undefined, [config], 'other')
  expect(excluded.servers).toEqual([])
  await excluded.close()
  const connection = await openMcp(undefined, [config], 'trusted')
  try {
    expect(connection.servers[0].capabilities).toMatchObject({ resources: true, prompts: true })
    const refs = connection.servers[0].references!
    const resource = refs.find((r) => r.kind === 'resource')!
    const prompt = refs.find((r) => r.name === 'review')!
    const prototypePrompt = refs.find((r) => r.name === 'prototype-argument')!
    expect(prototypePrompt.arguments).toEqual([{ name: 'toString', required: true }])
    await expect(
      connection.snapshot({ server: config.name, kind: 'prompt', id: prototypePrompt.id })
    ).rejects.toThrow('MCP Prompt 参数无效')
    expect(
      (await connection.snapshot({ server: config.name, kind: resource.kind, id: resource.id }))
        .text
    ).toBe('真实资源：安全测试')
    await expect(
      connection.snapshot({ server: config.name, kind: prompt.kind, id: prompt.id })
    ).rejects.toThrow()
    expect(
      (
        await connection.snapshot({
          server: config.name,
          kind: prompt.kind,
          id: prompt.id,
          arguments: { topic: '安全' },
        })
      ).text
    ).toBe('[user] 审查：安全')
    await expect(
      connection.snapshot({ server: config.name, kind: resource.kind, id: '0'.repeat(64) })
    ).rejects.toThrow()
    await expect(
      connection.snapshot(
        { server: config.name, kind: resource.kind, id: resource.id },
        AbortSignal.abort()
      )
    ).rejects.toThrow()
    const startup = new McpStartup()
    const catalog = await startup.catalog([config], 'trusted')
    try {
      await expect(
        catalog.snapshot({ server: config.name, kind: resource.kind, id: resource.id })
      ).rejects.toThrow()
    } finally {
      await catalog.close()
    }
  } finally {
    await connection.close()
  }
})

it('发送前停止真实 MCP 引用：不继续获取下一条，不创建 Run', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'awb-mcp-stop-'))
  const marker = join(dir, 'requests.txt'),
    config = join(dir, 'mcp.json')
  const provider = await startWebModel()
  await writeFile(
    config,
    JSON.stringify({
      servers: [
        {
          name: 'stop-fixture',
          transport: 'stdio',
          command: process.execPath,
          args: [fileURLToPath(new URL('./fixtures/reference-mcp.ts', import.meta.url)), marker],
          env: {},
        },
      ],
    })
  )
  const env = {
    AGENT_DATA_DIR: dir,
    AGENT_PROVIDER: 'compatible',
    AGENT_MODEL: 'browser-mock',
    AGENT_BASE_URL: provider.url,
    AGENT_API_KEY: 'MOCK_KEY_ONLY',
    AGENT_PROFILES_FILE: '',
    AGENT_MCP_CONFIG: config,
    AGENT_MCP_INSTALL_FILE: '',
    AGENT_PRESET: 'general',
    AGENT_PERMISSIONS: '',
    AGENT_SEARCH_PROVIDER: 'none',
    AGENT_WORKSPACE: '',
    AGENT_SKILLS_DIR: '',
    AGENT_EXTENSIONS: '',
  }
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value)
  const app = new Hono(),
    store = new AppStore()
  let web: Awaited<ReturnType<typeof mountChat>> | undefined
  const post = (path: string, body: unknown = {}) =>
    app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  try {
    web = await mountChat(app, store)
    const session = (await (await post('/api/sessions')).json()) as { id: string }
    expect(session.id).toBeTruthy()
    const management = (await (
      await app.request('/api/tools/management?session=' + session.id)
    ).json()) as {
      mcp: { name: string; references: McpReferenceItem[] }[]
    }
    const discovered = management.mcp.find((s) => s.name === 'stop-fixture')!.references
    const references = ['slow', 'next'].map((name) => {
      const reference = discovered.find((r) => r.name === name)!
      return { server: 'stop-fixture', kind: reference.kind, id: reference.id, confirmed: true }
    })
    const path = '/api/sessions/' + session.id
    const send = post(path + '/chat', {
      action: 'send',
      text: '读取资料',
      mcpReferences: references,
    })
    await vi.waitFor(async () => expect(await readFile(marker, 'utf8')).toBe('slow\n'), {
      timeout: 5000,
    })
    expect((await post(path + '/stop')).ok).toBe(true)
    const result = await send
    expect(await readFile(marker, 'utf8')).toBe('slow\n')
    expect(result.status).toBe(409)
    expect(store.listRuns(session.id)).toEqual([])
  } finally {
    await web?.close()
    if (!web) store.close()
    await provider.close()
    vi.unstubAllEnvs()
    await rm(dir, { recursive: true, force: true })
  }
})

it('Registry 仅发现固定 HTTPS 候选，不启动 package 或内网服务', async () => {
  let requests = 0
  const registry = new McpRegistry(async (input) => {
    requests++
    const url = new URL(input)
    expect(url.origin).toBe('https://registry.modelcontextprotocol.io')
    expect(url.searchParams.get('search')).toBe('example')
    return Response.json({
      servers: [
        {
          server: {
            name: 'example/public',
            version: '1',
            remotes: [{ type: 'streamable-http', url: 'https://example.com/mcp' }],
          },
        },
        {
          server: {
            name: 'example/private',
            version: '1',
            remotes: [{ type: 'streamable-http', url: 'https://127.0.0.1/mcp' }],
          },
        },
        { server: { name: 'example/pkg', version: '1', packages: [{ identifier: 'untrusted' }] } },
      ],
    })
  })
  const page = await registry.discover('example')
  expect(page.servers.map((s) => s.installable)).toEqual([true, false, false])
  expect(registry.selected(page.servers[0].id, 'trusted')).toMatchObject({
    server: { url: 'https://example.com/mcp', trust: 'public', workspace: 'trusted' },
    source: { name: 'example/public', version: '1' },
  })
  expect(() => registry.selected(page.servers[1].id)).toThrow()
  expect(() => publicMcpUrl('https://198.18.0.1/mcp')).toThrow()
  const dir = await mkdtemp(join(tmpdir(), 'awb-registry-install-'))
  try {
    const env = { AGENT_DATA_DIR: dir }
    const store = await ManagedInstallations.open(env)
    const selected = registry.selected(page.servers[0].id, 'trusted')
    const preview = await store.previewMcp(selected.server, selected.source)
    const initial = await store.state()
    expect(initial.mcp.find((item) => item.name === preview.name)).toBeUndefined()
    await store.change({
      kind: 'mcp',
      action: 'install',
      confirmed: true,
      name: preview.name,
      digest: preview.digest,
      token: preview.token,
      revision: initial.revision,
    })
    expect((await store.state()).restartRequired).toBe(true)
    expect(store.active.mcp).toEqual([])
    const restarted = await ManagedInstallations.open(env)
    expect(restarted.active.mcp[0]).toMatchObject({ workspace: 'trusted', trust: 'public' })
    const active = await restarted.state()
    await restarted.change({
      kind: 'mcp',
      action: 'disable',
      confirmed: true,
      name: preview.name,
      digest: preview.digest,
      revision: active.revision,
    })
    expect((await ManagedInstallations.open(env)).active.mcp).toEqual([])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
  expect(requests).toBe(1)
})

it('真实本地授权服务器验证 SDK OAuth PKCE、单次 state、受限凭据存储', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'awb-mcp-oauth-'))
  let origin = '',
    challenge = '',
    exchanges = 0
  const http = createServer(async (req, res) => {
    if (req.url?.startsWith('/.well-known/oauth-protected-resource')) {
      return void res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ resource: origin + '/mcp', authorization_servers: [origin] }))
    }
    if (req.url?.startsWith('/.well-known/oauth-authorization-server')) {
      return void res.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          issuer: origin,
          authorization_endpoint: origin + '/authorize',
          token_endpoint: origin + '/token',
          response_types_supported: ['code'],
          grant_types_supported: ['authorization_code'],
          token_endpoint_auth_methods_supported: ['none'],
          code_challenge_methods_supported: ['S256'],
        })
      )
    }
    if (req.url === '/mcp') {
      if (req.headers.authorization !== 'Bearer fixture-token') return void res.writeHead(401).end()
      if (req.method === 'DELETE') return void res.writeHead(204).end()
      if (req.method !== 'POST') return void res.writeHead(405).end()
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk)
      const call = JSON.parse(Buffer.concat(chunks).toString())
      if (call.id === undefined) return void res.writeHead(202).end()
      const result =
        call.method === 'initialize'
          ? {
              protocolVersion: call.params.protocolVersion,
              capabilities: { resources: {}, prompts: {} },
              serverInfo: { name: 'fixture-http', version: '1' },
            }
          : call.method === 'resources/list'
            ? { resources: [{ uri: 'memory://private', name: '授权资源' }] }
            : call.method === 'prompts/list'
              ? { prompts: [{ name: 'approved' }] }
              : call.method === 'prompts/get'
                ? { messages: [{ role: 'assistant', content: { type: 'text', text: '远端模板' } }] }
                : call.method === 'resources/read'
                  ? { contents: [{ uri: 'memory://private', text: '授权后实际返回内容' }] }
                  : undefined
      return void res.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: call.id,
          ...(result ? { result } : { error: { code: -32601, message: 'unsupported' } }),
        })
      )
    }
    if (req.url === '/token') {
      exchanges++
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk)
      const body = new URLSearchParams(Buffer.concat(chunks).toString())
      if (
        body.get('code') !== 'fixture-code' ||
        body.get('client_id') !== 'fixture-public' ||
        createHash('sha256')
          .update(body.get('code_verifier') ?? '')
          .digest('base64url') !== challenge
      )
        return void res.writeHead(400).end()
      return void res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(
          JSON.stringify({ access_token: 'fixture-token', token_type: 'Bearer', expires_in: 3600 })
        )
    }
    res.writeHead(404).end()
  })
  http.listen(0, '127.0.0.1')
  await once(http, 'listening')
  origin = 'http://127.0.0.1:' + (http.address() as AddressInfo).port
  const env = { AGENT_DATA_DIR: dir, AGENT_PORT: '3210' }
  const oauth = new McpOAuth(env)
  const server = {
    name: 'fixture',
    transport: 'http' as const,
    url: origin + '/mcp',
    headers: {},
    oauth: { issuer: origin, clientId: 'fixture-public' },
  }
  try {
    const authorization = new URL(await oauth.begin(server))
    expect(authorization.origin).toBe(origin)
    expect(authorization.searchParams.get('code_challenge_method')).toBe('S256')
    challenge = authorization.searchParams.get('code_challenge')!
    const state = authorization.searchParams.get('state')!
    expect(challenge).toBeTruthy()
    await expect(oauth.complete('invalid', 'fixture-code')).rejects.toThrow()
    expect(exchanges).toBe(0)
    await oauth.complete(state, 'fixture-code')
    expect((await readMcpOAuthToken(server, env))?.token).toBe('fixture-token')
    await expect(oauth.complete(state, 'fixture-code')).rejects.toThrow()
    expect(exchanges).toBe(1)
    const connection = await openMcp(undefined, [server], undefined, env)
    try {
      const refs = connection.servers[0].references!
      const resource = refs.find((r) => r.kind === 'resource')!,
        prompt = refs.find((r) => r.kind === 'prompt')!
      expect(
        (await connection.snapshot({ server: server.name, kind: resource.kind, id: resource.id }))
          .text
      ).toBe('授权后实际返回内容')
      expect(
        (await connection.snapshot({ server: server.name, kind: prompt.kind, id: prompt.id })).text
      ).toBe('[assistant] 远端模板')
      await oauth.forget(server)
      expect(await readMcpOAuthToken(server, env)).toBeUndefined()
      await expect(
        connection.snapshot({ server: server.name, kind: resource.kind, id: resource.id })
      ).rejects.toThrow()
    } finally {
      await connection.close()
    }
  } finally {
    oauth.close()
    http.closeAllConnections()
    await new Promise<void>((resolve) => http.close(() => resolve()))
    await rm(dir, { recursive: true, force: true })
  }
})
