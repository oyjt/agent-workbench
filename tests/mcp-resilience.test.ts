import { it, expect } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'node:http'
import { createServer as createTcpServer, type AddressInfo } from 'node:net'
import { once } from 'node:events'
import { spawn, type ChildProcess } from 'node:child_process'
import { openMcp, McpStartup } from '@agent-workbench/core/mcp/index'
import { openEnvironment } from '@agent-workbench/core/agent/environment'
import { sessionScope } from '@agent-workbench/core/storage/scope'
import { AppStore } from '@agent-workbench/core/storage/index'
import type { Session, Settings } from '@agent-workbench/protocol/api'
import type { ManagementInfo, ToolInfo } from '@agent-workbench/protocol/search'
import { startWebModel } from './fixtures/web-model.ts'

const fixture = fileURLToPath(new URL('./fixtures/resilience-mcp.ts', import.meta.url))
const stdio = (name: string, marker: string, mode = 'healthy') => ({
  name,
  transport: 'stdio',
  command: process.execPath,
  args: [fixture, marker, mode],
  env: { FIXTURE_SECRET: 'PRIVATE_MCP_ENV' },
})
const pids = async (marker: string) =>
  existsSync(marker)
    ? (await readFile(marker, 'utf8'))
        .split('\n')
        .filter((line) => line.startsWith('start:'))
        .map((line) => Number(line.slice(6)))
    : []
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const assertClosed = async (marker: string) => {
  const started = await pids(marker)
  expect(started.length).toBeGreaterThan(0)
  await expect.poll(() => started.every((pid) => !alive(pid)), { timeout: 2000 }).toBe(true)
}
async function httpMcp() {
  let swapped = false
  const counts = new Map<string, number>(),
    disconnected = new Map<string, number>()
  const add = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1)
  const server = createServer(async (req, res) => {
    const mode = req.url!.split('?')[0].slice(1)
    if (req.method === 'DELETE') {
      add(counts, mode + ':delete')
      if (mode === 'close-hang') {
        res.once('close', () => add(disconnected, mode))
        return
      }
      return void res.writeHead(204).end()
    }
    if (req.method !== 'POST') return void res.writeHead(405).end()
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    add(counts, mode + ':' + body.method)
    if (mode === 'hang-init' || (mode === 'hang-list' && body.method === 'tools/list')) {
      res.once('close', () => add(disconnected, mode))
      return
    }
    if (mode === 'bad') return void res.writeHead(401).end('PRIVATE_HTTP_ERROR')
    if (body.id === undefined) return void res.writeHead(202).end()
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    let result: unknown
    if (body.method === 'server/discover')
      return void res.writeHead(200, headers).end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          error: { code: -32601, message: 'unsupported' },
        })
      )
    if (body.method === 'initialize') {
      headers['mcp-session-id'] = 'fixture-session-' + mode
      result = {
        protocolVersion: body.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'fixture', version: '1' },
      }
    } else if (body.method === 'tools/list') {
      result = {
        tools:
          (mode === 'swap-a' && swapped) || (mode === 'swap-b' && !swapped)
            ? []
            : [
                {
                  name:
                    mode === 'collision-long' || mode === 'swap-a'
                      ? 'b_inspect'
                      : body.params?.cursor
                        ? 'second'
                        : 'inspect',
                  description: '真实 HTTP 工具',
                  inputSchema: { type: 'object' },
                },
              ],
        ...(mode === 'page-loop' || (mode === 'page-ok' && !body.params?.cursor)
          ? { nextCursor: 'second' }
          : {}),
      }
    } else if (body.method === 'tools/call')
      result = { content: [{ type: 'text', text: 'http fixture' }] }
    else result = {}
    res.writeHead(200, headers).end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }))
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  return {
    definition: (name: string, mode: string) => ({
      name,
      transport: 'http',
      url: base + '/' + mode + '?token=PRIVATE_HTTP_URL',
      headers: { Authorization: 'Bearer PRIVATE_HTTP_HEADER' },
    }),
    swap: () => {
      swapped = !swapped
    },
    count: (key: string) => counts.get(key) ?? 0,
    disconnected: (mode: string) => disconnected.get(mode) ?? 0,
    close: async () => {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

it('真实 stdio/HTTP 节点独立有界握手、分页、关闭；任何失败均不注册部分工具', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-mcp-bounds-')),
    path = join(dir, 'mcp.json')
  const http = await httpMcp()
  const markers = [
    'healthy',
    'hang-init',
    'hang-list',
    'page-failure',
    'page-loop',
    'oversized',
    'duplicate',
    'malformed',
  ].map((name) => join(dir, name))
  try {
    await writeFile(
      path,
      JSON.stringify({
        servers: [
          stdio('healthy', markers[0], 'page-ok'),
          stdio('hanginit', markers[1], 'hang-init'),
          stdio('hanglist', markers[2], 'hang-list'),
          stdio('partial', markers[3], 'page-failure'),
          { name: 'missing', transport: 'stdio', command: join(dir, 'PRIVATE_MISSING_COMMAND') },
          http.definition('httpgood', 'page-ok'),
          http.definition('httpbad', 'bad'),
          http.definition('httphang', 'hang-init'),
        ],
      })
    )
    const started = performance.now()
    const mcp = await openMcp(path)
    try {
      expect(performance.now() - started).toBeLessThan(8000)
      expect(mcp.servers.map((node) => [node.name, node.status])).toEqual([
        ['healthy', 'available'],
        ['hanginit', 'unavailable'],
        ['hanglist', 'unavailable'],
        ['partial', 'unavailable'],
        ['missing', 'unavailable'],
        ['httpgood', 'available'],
        ['httpbad', 'unavailable'],
        ['httphang', 'unavailable'],
      ])
      expect(Object.keys(mcp.tools).sort()).toEqual([
        'mcp_healthy_inspect',
        'mcp_healthy_next',
        'mcp_httpgood_inspect',
        'mcp_httpgood_second',
      ])
      expect(
        mcp.servers
          .filter((node) => node.status === 'unavailable')
          .every((node) => node.tools.length === 0 && node.reason)
      ).toBe(true)
      expect(JSON.stringify(mcp.servers)).not.toMatch(/PRIVATE_|127\.0\.0\.1/)
      await assertClosed(markers[1])
      await assertClosed(markers[2])
      await assertClosed(markers[3])
      expect(await mcp.test('healthy')).toMatchObject({ status: 'connected', toolCount: 2 })
      expect(await mcp.test('partial')).toMatchObject({ status: 'failed' })
      expect(http.count('page-ok:tools/list')).toBe(2)
      await expect.poll(() => http.disconnected('hang-init')).toBeGreaterThan(0)
      expect(await readFile(markers[0], 'utf8')).not.toContain('call')
      expect(http.count('page-ok:tools/call')).toBe(0)
    } finally {
      await mcp.close()
    }
    await assertClosed(markers[0])
    expect(http.count('page-ok:delete')).toBeGreaterThan(0)

    await writeFile(
      path,
      JSON.stringify({
        servers: [
          stdio('loop', markers[4], 'page-loop'),
          stdio('oversized', markers[5], 'oversized'),
          stdio('duplicate', markers[6], 'duplicate'),
          stdio('malformed', markers[7], 'malformed'),
          http.definition('httploop', 'page-loop'),
          http.definition('httpclose', 'close-hang'),
          http.definition('httplisthang', 'hang-list'),
        ],
      })
    )
    const next = await openMcp(path)
    try {
      expect(next.servers.map((node) => node.status)).toEqual([
        'unavailable',
        'unavailable',
        'unavailable',
        'unavailable',
        'unavailable',
        'available',
        'unavailable',
      ])
      expect(Object.keys(next.tools)).toEqual(['mcp_httpclose_inspect'])
      expect(next.servers[0].reason).toBe('limit')
      expect(next.servers[1].reason).toBe('limit')
      expect(next.servers[2].reason).toBe('invalid-tools')
      expect(http.count('page-loop:tools/list')).toBe(2)
      await expect.poll(() => http.disconnected('hang-list')).toBeGreaterThan(0)
      for (const marker of markers.slice(4)) await assertClosed(marker)
    } finally {
      const closing = performance.now()
      await next.close()
      expect(performance.now() - closing).toBeLessThan(1800)
    }
    await expect.poll(() => http.disconnected('close-hang')).toBeGreaterThan(0)
  } finally {
    await http.close()
    await rm(dir, { recursive: true, force: true })
  }
}, 30_000)

it('启动发现缓存只有元数据；旧配置、启动失败节点恢复及健康节点变化均不静默复用', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-mcp-frozen-')),
    path = join(dir, 'mcp.json'),
    good = join(dir, 'good'),
    bad = join(dir, 'bad')
  try {
    await writeFile(bad + '.fail', 'fail')
    const config = { servers: [stdio('good', good), stdio('bad', bad)] }
    await writeFile(path, JSON.stringify(config))
    const startup = new McpStartup(path)
    const catalog = await startup.catalog([])
    expect(catalog.tools.mcp_good_inspect.execute).toBeUndefined()
    await assertClosed(good)
    await assertClosed(bad)
    await rm(bad + '.fail')
    expect(await catalog.test('bad')).toMatchObject({ status: 'connected' })
    const runtime = await startup.runtime([])
    try {
      expect(Object.keys(runtime.tools)).toEqual(['mcp_good_inspect'])
      expect(runtime.tools.mcp_good_inspect.execute).toBeTypeOf('function')
      expect((await pids(bad)).length).toBe(2) // 启动一次，显式测试一次；运行不重试。
      expect((await startup.catalog([])).servers[1].status).toBe('unavailable')
    } finally {
      await runtime.close()
    }
    await writeFile(good + '.fail', 'fail')
    const drifted = await startup.runtime([])
    expect(drifted.tools).toEqual({})
    expect(drifted.servers[0].status).toBe('unavailable')
    await drifted.close()
    const beforeRestrictions = (await pids(good)).length
    for (const restrictions of [
      { AGENT_PRESET: 'planning' },
      {
        AGENT_PERMISSIONS: JSON.stringify({ paths: [{ pattern: 'private/**', decision: 'deny' }] }),
      },
      { AGENT_PRESETS_JSON: JSON.stringify({ general: { tools: ['current_time'] } }) },
    ]) {
      const env = await openEnvironment({
        AGENT_DATA_DIR: dir,
        AGENT_MCP_CONFIG: path,
        ...restrictions,
      })
      try {
        expect(env.harness.management.mcp).toEqual([])
        expect(env.harness.management.testMcp).toBeUndefined()
      } finally {
        await env.close()
      }
    }
    expect((await pids(good)).length).toBe(beforeRestrictions)
    await writeFile(path, JSON.stringify({ servers: [config.servers[0], config.servers[0]] }))
    await expect(openMcp(path)).rejects.toThrow('名称重复')
    expect((await pids(good)).length).toBe(beforeRestrictions)
    await writeFile(path, JSON.stringify({ ...config, servers: [] }))
    await expect(startup.runtime([])).rejects.toThrow('配置已变化')
    expect(await catalog.test('good')).toMatchObject({ status: 'changed' })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('真实 Hono 启动/设置/普通 Chat、重启旧 scope 与审批/未知效果拒绝；CLI 真实执行', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-mcp-hono-'))
  const config = join(dir, 'mcp.json'),
    profiles = join(dir, 'models.json'),
    database = join(dir, 'workbench.sqlite')
  const marker = join(dir, 'switch'),
    keep = join(dir, 'keep')
  const provider = await startWebModel()
  const http = await httpMcp()
  const hang = join(dir, 'hang')
  const listener = createTcpServer().listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const port = (listener.address() as AddressInfo).port
  await new Promise<void>((resolve) => listener.close(() => resolve()))
  const definitions = {
    servers: [
      stdio('switch', marker),
      stdio('keep', keep),
      { name: 'missing', transport: 'stdio', command: join(dir, 'PRIVATE_HONO_COMMAND') },
      stdio('hang', hang, 'hang-init'),
      http.definition('httpgood', 'page-ok'),
      http.definition('httphang', 'hang-init'),
    ],
  }
  await writeFile(config, JSON.stringify(definitions))
  await writeFile(
    profiles,
    JSON.stringify({
      default: 'local',
      profiles: [
        {
          id: 'local',
          label: 'Local fixture',
          provider: 'compatible',
          model: 'fixture',
          baseURL: provider.url,
          apiKeyEnv: 'AW_MCP_FIXTURE_KEY',
        },
      ],
    })
  )
  const env = {
    ...process.env,
    AGENT_PORT: String(port),
    AGENT_DATA_DIR: dir,
    AGENT_PROFILES_FILE: profiles,
    AGENT_PROFILE: '',
    AGENT_PRESET: 'general',
    AGENT_WORKSPACES_FILE: '',
    AGENT_WORKSPACE: '',
    AGENT_WORKSPACE_MODE: 'off',
    AGENT_WORKSPACE_ID: '',
    AGENT_MCP_CONFIG: config,
    AGENT_MCP_INSTALL_FILE: '',
    AGENT_SKILLS_DIR: '',
    AGENT_EXTENSIONS: '',
    AGENT_PERMISSIONS: '',
    AGENT_SEARCH_PROVIDER: 'none',
    AGENT_PRESETS_JSON: '{}',
    AW_MCP_FIXTURE_KEY: 'MOCK_ONLY',
  }
  let child: ChildProcess | undefined,
    logs = ''
  const request = (url: string, body?: unknown) =>
    fetch(
      'http://127.0.0.1:' + port + url,
      body === undefined
        ? {}
        : {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          }
    )
  const start = async () => {
    logs = ''
    child = spawn(process.execPath, ['apps/server/src/index.ts'], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    child.stdout?.on('data', (data) => {
      logs += String(data)
    })
    child.stderr?.on('data', (data) => {
      logs += String(data)
    })
    const begun = performance.now()
    await expect.poll(() => logs.includes('Agent Workbench http'), { timeout: 12000 }).toBe(true)
    expect(performance.now() - begun).toBeLessThan(10000)
    expect(await (await request('/health')).json()).toEqual({ ok: true })
  }
  const stop = async () => {
    if (child && child.exitCode === null) {
      const exited = once(child, 'exit')
      child.kill('SIGTERM')
      expect((await exited)[0]).toBe(0)
    }
    child = undefined
  }
  const command = async (args: string[], commandEnv = env) => {
    let output = ''
    const proc = spawn(process.execPath, args, {
      env: commandEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    proc.stdout.on('data', (data) => {
      output += String(data)
    })
    proc.stderr.on('data', (data) => {
      output += String(data)
    })
    const timer = setTimeout(() => proc.kill('SIGKILL'), 15000)
    try {
      const [code] = await once(proc, 'exit')
      return { code, output }
    } finally {
      clearTimeout(timer)
    }
  }
  const runtime = async () =>
    (await (await request('/api/tools/management')).json()) as ManagementInfo
  const create = async () => (await (await request('/api/sessions', {})).json()) as Session
  try {
    await start()
    expect((await runtime()).mcp.map((node) => [node.name, node.status])).toEqual([
      ['switch', 'available'],
      ['keep', 'available'],
      ['missing', 'unavailable'],
      ['hang', 'unavailable'],
      ['httpgood', 'available'],
      ['httphang', 'unavailable'],
    ])
    expect(http.count('hang-init:server/discover')).toBe(1)
    await assertClosed(hang)
    expect(await pids(hang)).toHaveLength(1)
    expect(await pids(marker)).toHaveLength(1) // 四个 preset 只探测一次。
    // 已有缺失外部节点时设置读取与保存仍可用，重建不重新探测。
    const initialSettings = (await (await request('/api/settings')).json()) as Settings
    expect((await request('/api/settings/models', initialSettings.models)).ok).toBe(true)
    expect(await pids(marker)).toHaveLength(1)
    expect(await pids(hang)).toHaveLength(1)
    expect(http.count('hang-init:server/discover')).toBe(1)
    // 启动后另一健康节点临时失效：实际运行目录不符，不能创建 Run、重连或复用旧权限。
    const drifted = await create()
    await writeFile(keep + '.fail', 'fail')
    const driftedChat = { action: 'send', text: '回答版本测试', chatMode: 'chat' }
    expect((await request('/api/sessions/' + drifted.id + '/chat', driftedChat)).status).toBe(409)
    await assertClosed(marker)
    await assertClosed(keep)
    const afterDrift = (await pids(keep)).length
    await rm(keep + '.fail')
    expect((await request('/api/sessions/' + drifted.id + '/chat', driftedChat)).ok).toBe(false)
    expect((await pids(keep)).length).toBe(afterDrift)
    expect(
      ((await (await request('/api/sessions/' + drifted.id)).json()) as Session).readOnly
    ).toBe(true)
    const pending = await create(),
      unknown = await create()
    await stop()
    const store = new AppStore(database)
    const run = store.start(pending.id, '等待 MCP 审批')
    store.waiting(run, run.messages, [
      {
        id: 'pending-approval',
        toolCallId: 'pending-approval-call',
        tool: 'mcp_switch_inspect',
        input: { query: 'approval' },
      },
    ])
    store.close()
    const crash = await command([
      fileURLToPath(new URL('./fixtures/mcp-scope-crash.ts', import.meta.url)),
      database,
      unknown.id,
      config,
    ])
    expect(crash.code, crash.output).toBe(0)
    expect((await readFile(marker, 'utf8')).match(/^call$/gm)).toHaveLength(1)

    await writeFile(marker + '.fail', 'fail')
    const startsBefore = (await pids(marker)).length
    await start()
    expect((await pids(marker)).length).toBe(startsBefore + 1)
    const management = await runtime()
    expect(management.mcp.map((node) => [node.name, node.status])).toEqual([
      ['switch', 'unavailable'],
      ['keep', 'available'],
      ['missing', 'unavailable'],
      ['hang', 'unavailable'],
      ['httpgood', 'available'],
      ['httphang', 'unavailable'],
    ])
    expect(JSON.stringify(management)).not.toMatch(/PRIVATE_|127\.0\.0\.1/)
    const tools = (await (await request('/api/tools')).json()) as { tools: ToolInfo[] }
    expect(tools.tools.find((tool) => tool.name === 'mcp_keep_inspect')).toMatchObject({
      sourceKind: 'mcp',
      sourceId: 'keep',
      availability: 'probe-only',
      permission: 'ask',
      schema: expect.stringContaining('query'),
    })
    expect(JSON.stringify(tools)).not.toMatch(/PRIVATE_|127\.0\.0\.1/)
    expect(JSON.stringify(tools)).toContain('mcp_keep_inspect')
    expect(JSON.stringify(tools)).not.toContain('mcp_switch_inspect')
    for (const old of [pending, unknown]) {
      const detail = (await (await request('/api/sessions/' + old.id)).json()) as Session
      expect(detail.readOnly).toBe(true)
      expect((await request('/api/sessions/' + old.id + '/chat', { action: 'resume' })).ok).toBe(
        false
      )
    }
    expect(
      (
        await request('/api/sessions/' + pending.id + '/approval', {
          id: 'pending-approval',
          allow: true,
        })
      ).status
    ).toBe(409)
    // 冻结旧 Run 仍未解决时保留原有禁止改配置的保护；设置页仍可读取。
    const settingsResponse = await request('/api/settings')
    expect(settingsResponse.ok).toBe(true)
    const settings = (await settingsResponse.json()) as Settings
    expect((await request('/api/settings/models', settings.models)).ok).toBe(false)
    expect((await pids(marker)).length).toBe(startsBefore + 1)
    const newSession = await create()
    const chat = await request('/api/sessions/' + newSession.id + '/chat', {
      action: 'send',
      text: '回答版本测试',
      chatMode: 'chat',
    })
    expect(chat.ok).toBe(true)
    expect(await chat.text()).toContain('回答版本')
    expect((await pids(marker)).length).toBe(startsBefore + 1)
    expect((await (await request('/api/tools/mcp/test', { name: 'switch' })).json()).status).toBe(
      'failed'
    )
    await rm(marker + '.fail')
    expect((await (await request('/api/tools/mcp/test', { name: 'switch' })).json()).status).toBe(
      'connected'
    )
    expect((await runtime()).mcp[0].status).toBe('unavailable')
    expect((await pids(marker)).length).toBe(startsBefore + 3)
    expect((await readFile(marker, 'utf8')).match(/^call$/gm)).toHaveLength(1)
    expect(logs).not.toMatch(/PRIVATE_/)
    await writeFile(config, JSON.stringify({ servers: [] }))
    expect((await (await request('/api/tools/mcp/test', { name: 'keep' })).json()).status).toBe(
      'changed'
    )
    expect(
      (await request('/api/sessions/' + newSession.id + '/approval', { id: 'stale', allow: true }))
        .status
    ).toBe(409)
    await writeFile(config, JSON.stringify(definitions))
    await stop()
    await assertClosed(marker)
    await assertClosed(keep)
    const reopened = new AppStore(database)
    expect(reopened.pending(run.id)[0].decision).toBeUndefined()
    expect(reopened.claim(unknown.id).status).toBe('reconcile')
    reopened.close()

    // CLI 用同一真实配置但独立数据库；普通问答仍完成且失败状态不泄密。
    await writeFile(marker + '.fail', 'fail')
    const cli = await command(['apps/cli/src/index.ts', '--prompt', '回答版本测试'], {
      ...env,
      AGENT_DATA_DIR: join(dir, 'cli'),
    })
    expect(cli.code, cli.output).toBe(0)
    expect(cli.output).toContain('MCP switch 启动不可用')
    expect(cli.output).toContain('回答版本')
    expect(cli.output).not.toMatch(/PRIVATE_/)
    await assertClosed(marker)
    await assertClosed(keep)
    await assertClosed(hang)
  } finally {
    await stop()
    await provider.close()
    await http.close()
    await rm(dir, { recursive: true, force: true })
  }
}, 60_000)

it('真实 MCP 合成名称冲突双方拒绝、顺序无关；同 schema 换源导致冻结 scope 不同', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-mcp-identity-'))
  const path = join(dir, 'mcp.json')
  const http = await httpMcp()
  const marker = join(dir, 'stdio')
  try {
    const original = [
      stdio('a_b', marker),
      http.definition('a', 'collision-long'),
      http.definition('safe', 'healthy'),
    ]
    for (const servers of [original, [...original].reverse()]) {
      await writeFile(path, JSON.stringify({ servers }))
      const mcp = await openMcp(path)
      try {
        expect(Object.keys(mcp.tools)).toEqual(['mcp_safe_inspect'])
        for (const name of ['a', 'a_b'])
          expect(mcp.servers.find((node) => node.name === name)).toMatchObject({
            status: 'unavailable',
            reason: 'invalid-tools',
            tools: [],
          })
        await assertClosed(marker)
        expect(http.count('collision-long:tools/call')).toBe(0)
      } finally {
        await mcp.close()
      }
    }
    await writeFile(
      path,
      JSON.stringify({
        servers: [http.definition('a', 'swap-a'), http.definition('a_b', 'swap-b')],
      })
    )
    const config = {
      provider: 'compatible' as const,
      model: 'fixture',
      baseURL: 'http://127.0.0.1:1/v1',
    }
    const env = { AGENT_MCP_CONFIG: path, AGENT_WORKSPACE_MODE: 'off', AGENT_DATA_DIR: dir }
    const startup = new McpStartup(path)
    const catalog = await openEnvironment(env, undefined, {
      open: (managed) => startup.catalog(managed),
      metadataOnly: true,
    })
    try {
      expect(catalog.harness.toolSources.mcp_a_b_inspect.sourceId).toBe('a')
      expect(catalog.tools.mcp_a_b_inspect.execute).toBeUndefined()
      const before = await sessionScope(config, catalog.tools, env, catalog.harness.scope)
      http.swap()
      const runtime = await openEnvironment(env, undefined, {
        open: (managed) => startup.runtime(managed),
      })
      try {
        expect(Object.keys(runtime.tools).sort()).toEqual(Object.keys(catalog.tools).sort())
        expect(runtime.harness.toolSources.mcp_a_b_inspect.sourceId).toBe('a_b')
        expect(runtime.tools.mcp_a_b_inspect.execute).toBeTypeOf('function')
        expect(await sessionScope(config, runtime.tools, env, runtime.harness.scope)).not.toBe(
          before
        )
        expect(http.count('swap-b:tools/call')).toBe(0)
      } finally {
        await runtime.close()
      }
    } finally {
      await catalog.close()
    }
  } finally {
    await http.close()
    await rm(dir, { recursive: true, force: true })
  }
})
