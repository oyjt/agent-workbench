import { it, expect } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer, type AddressInfo } from 'node:net'
import { createHash } from 'node:crypto'
import { SkillSources } from '@agent-workbench/core/skills/sources'
import { preparePlugin } from '@agent-workbench/core/extensions/declarative'
import { ManagedInstallations } from '@agent-workbench/core/config/managed-tools'
import { openEnvironment } from '@agent-workbench/core/agent/environment'
import { createModel } from '@agent-workbench/core/providers/index'
import { AppStore } from '@agent-workbench/core/storage/index'
import { streamChat } from '@agent-workbench/core/agent/chat'
import { permission } from '@agent-workbench/core/policy/index'
import { resolveSkillCommand } from '@agent-workbench/protocol/search'
import { startWebModel } from './fixtures/web-model.ts'

const skill = '---\nname: plugin-review\ndescription: Plugin review\n---\n真实插件技能快照'
const manifest = {
  id: 'quality',
  version: '1.0.0',
  compatibility: '1',
  description: '质量审查',
  permissions: ['skills:read', 'mcp:request', 'run:audit'],
  skills: ['skills/plugin-review'],
  commands: [{ name: 'review', description: '审查任务', skill: 'plugin-review' }],
  hooks: [{ event: 'run:end', action: 'audit' }],
  mcp: ['plugin-fixture'],
}
const file = (path: string, text: string) => ({
  path,
  data: Buffer.from(text).toString('base64'),
})
const files = (value: unknown = manifest) => [
  file('plugin.json', JSON.stringify(value)),
  file('skills/plugin-review/SKILL.md', skill),
]
const prepare = (value: unknown = manifest) => preparePlugin(files(value), { kind: 'local' })

it('严格数据清单与真实可信 MCP、命令、技能、审计和受管生命周期组合', async () => {
  expect(() => prepare({ ...manifest, skills: ['../unsafe'] })).toThrow()
  expect(() => prepare({ ...manifest, hooks: [{ event: 'run:end', action: 'shell' }] })).toThrow()
  expect(() => prepare({ ...manifest, permissions: ['skills:read'] })).toThrow()
  expect(() =>
    prepare({ ...manifest, commands: [...manifest.commands, ...manifest.commands] })
  ).toThrow()
  expect(() =>
    preparePlugin([...files(), file('index.js', 'throw Error("NEVER")')], { kind: 'local' })
  ).toThrow()
  // GitHub 传输 fixture：固定 commit、tree/blob 字节及本地清单使用同一验证。
  const sha = 'a'.repeat(40),
    tree = 'b'.repeat(40)
  const remoteFiles = files().map((f) => ({
    path: 'plugins/quality/' + f.path,
    bytes: Buffer.from(f.data, 'base64'),
  }))
  let mode = '100644',
    corrupt = false
  const sources = new SkillSources(async (url) => {
    if (url.hostname === 'raw.githubusercontent.com') {
      const selected = remoteFiles.find((f) => url.pathname.endsWith('/' + f.path))
      if (!selected) throw Error('未预期的下载')
      return corrupt ? Buffer.from('wrong') : selected.bytes
    }
    if (url.pathname.includes('/git/commits/'))
      return Buffer.from(JSON.stringify({ sha, tree: { sha: tree } }))
    return Buffer.from(
      JSON.stringify({
        truncated: false,
        tree: remoteFiles.map((f) => ({
          path: f.path,
          type: 'blob',
          mode,
          size: f.bytes.length,
          sha: createHash('sha1')
            .update('blob ' + f.bytes.length + '\0')
            .update(f.bytes)
            .digest('hex'),
        })),
      })
    )
  })
  const remotePackage = await sources.pluginFiles('example/plugin', sha, 'plugins/quality')
  const remote = preparePlugin(remotePackage.files, remotePackage.source)
  expect(remote.manifest).toMatchObject(prepare().manifest)
  expect(remote.digest).not.toBe(prepare().digest)
  corrupt = true
  await expect(sources.pluginFiles('example/plugin', sha, 'plugins/quality')).rejects.toThrow(
    '指纹'
  )
  corrupt = false
  mode = '120000'
  await expect(sources.pluginFiles('example/plugin', sha, 'plugins/quality')).rejects.toThrow()
  const dir = await mkdtemp(join(tmpdir(), 'awb-plugin-'))
  const trusted = join(dir, 'trusted.json'),
    marker = join(dir, 'started')
  const definition = {
    name: 'plugin-fixture',
    transport: 'stdio',
    command: process.execPath,
    args: [fileURLToPath(new URL('./fixtures/managed-mcp.ts', import.meta.url)), marker],
    env: {},
  }
  const trustedContent = JSON.stringify({ servers: [definition] })
  await writeFile(trusted, trustedContent)
  const env = {
    AGENT_DATA_DIR: dir,
    AGENT_MCP_INSTALL_FILE: trusted,
    AGENT_PRESET: 'general',
    AGENT_SEARCH_PROVIDER: 'none',
  }
  const provider = await startWebModel()
  const store = new AppStore()
  let current: Awaited<ReturnType<typeof openEnvironment>> | undefined
  try {
    const manager = await ManagedInstallations.open(env)
    const p = await manager.previewPlugin(prepare())
    const initial = await manager.state()
    const install = {
      kind: 'plugin' as const,
      action: 'install' as const,
      name: p.name,
      digest: p.digest,
      token: p.token,
      confirmed: true as const,
      revision: initial.revision,
    }
    await expect(manager.change(install)).rejects.toThrow('独立确认')
    expect(existsSync(marker)).toBe(false)
    let state = await manager.change({ ...install, mcpConfirmed: true })
    expect(state.plugins).toMatchObject([{ name: 'quality', active: false, installed: true }])
    expect(manager.active.plugins ?? []).toHaveLength(0)
    expect(existsSync(marker)).toBe(false)
    await expect(manager.previewPlugin(prepare({ ...manifest, id: 'another' }))).rejects.toThrow(
      '冲突'
    )
    const restart = await ManagedInstallations.open(env)
    current = await openEnvironment(env, restart.active)
    expect((await restart.state()).plugins).toMatchObject([{ name: 'quality', active: true }])
    expect(existsSync(marker)).toBe(true)
    const cmd = resolveSkillCommand(
      current.harness.management.commands,
      '/plugin-quality-review literal task'
    )
    expect(cmd).toMatchObject({
      command: { skill: { name: 'plugin-review' } },
      task: 'literal task',
    })
    const reference = current.harness.management.commands.find(
      (c) => c.id === 'plugin-quality-review'
    )!.skill
    expect((await current.harness.management.skillSnapshot(reference)).content).toBe(skill)
    expect(permission('mcp_plugin-fixture_inspect', current.tools, current.policy)).toBe('ask')
    const result = await current.tools['mcp_plugin-fixture_inspect'].execute!(
      {},
      { toolCallId: 'inspect', messages: [], context: undefined }
    )
    expect(JSON.stringify(result)).toContain('fixture')
    expect(await readFile(marker, 'utf8')).toContain('unexpected call')
    store.ensureSession('s', current.harness.scope)
    const model = createModel({
      provider: 'compatible',
      model: 'fixture',
      baseURL: provider.url,
      apiKey: 'FIXTURE_ONLY',
    })
    const run = store.start('s', '普通问答', undefined, 'off', { chatMode: 'chat' })
    expect((await streamChat(store, run, model, current, 64000, () => {})).status).toBe('completed')
    const events = store.events('s', run.id)
    expect(events.filter((e) => e.type === 'plugin.audit')).toMatchObject([
      {
        data: {
          id: 'quality',
          status: 'completed',
          digest: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
      },
    ])
    expect(JSON.stringify(events.filter((e) => e.type === 'plugin.audit'))).not.toContain(skill)
    store.auditPluginEnd(run, current.harness.extensions.auditPlugins())
    expect(store.events('s', run.id).filter((e) => e.type === 'plugin.audit')).toHaveLength(1)
    // 已取消的尝试仅记录真实暂停状态，不产生完成事件，也不执行额外工具。
    const markerBeforeCancel = await readFile(marker, 'utf8')
    store.ensureSession('cancelled', current.harness.scope)
    const cancelled = store.start('cancelled', '取消前普通问答', undefined, 'off', {
      chatMode: 'chat',
    })
    const abort = new AbortController()
    abort.abort()
    expect(
      (await streamChat(store, cancelled, model, current, 64000, () => {}, abort.signal)).status
    ).toBe('paused')
    const cancelledEvents = store.events('cancelled', cancelled.id)
    expect(cancelledEvents.filter((e) => e.type === 'plugin.audit')).toMatchObject([
      { data: { status: 'paused' } },
    ])
    expect(cancelledEvents.some((e) => e.type === 'run.completed')).toBe(false)
    expect(await readFile(marker, 'utf8')).toBe(markerBeforeCancel)
    // 实际数据库写入异常不改变已持久化完成结果。
    store.db.exec(
      "CREATE TRIGGER fail_plugin_audit BEFORE INSERT ON run_events WHEN NEW.type='plugin.audit' BEGIN SELECT RAISE(ABORT, 'fixture audit failure'); END"
    )
    const second = store.start('s', '再次普通问答', undefined, 'off', { chatMode: 'chat' })
    expect((await streamChat(store, second, model, current, 64000, () => {})).status).toBe(
      'completed'
    )
    expect(store.events('s', second.id).filter((e) => e.type === 'plugin.audit')).toHaveLength(0)
    await current.close()
    current = undefined
    const denied = await openEnvironment(
      {
        ...env,
        AGENT_PERMISSIONS: JSON.stringify({
          tools: { load_skill: 'deny', 'mcp_plugin-fixture_inspect': 'deny' },
        }),
      },
      restart.active
    )
    try {
      expect(denied.harness.management.commands).toEqual([])
      expect(permission('mcp_plugin-fixture_inspect', denied.tools, denied.policy)).toBe('deny')
      await expect(denied.harness.management.skillSnapshot(reference)).rejects.toThrow()
    } finally {
      await denied.close()
    }
    // CLI 调用同一固定快照入口；模型只指向免费本地 fixture。
    const cli = spawn(
      process.execPath,
      ['apps/cli/src/index.ts', '--prompt', '/plugin-quality-review 检查变更'],
      {
        env: {
          ...process.env,
          ...env,
          AGENT_PROVIDER: 'compatible',
          AGENT_MODEL: 'fixture',
          AGENT_BASE_URL: provider.url,
          AGENT_API_KEY: 'FIXTURE_ONLY',
          AGENT_PROFILE: '',
          AGENT_WORKSPACE_MODE: 'off',
          AGENT_WORKSPACE: '',
          AGENT_PROFILES_FILE: '',
          AGENT_MCP_CONFIG: '',
          AGENT_SKILLS_DIR: '',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    )
    let output = ''
    cli.stdout.on('data', (b) => (output += String(b)))
    cli.stderr.on('data', (b) => (output += String(b)))
    expect((await once(cli, 'exit'))[0], output).toBe(0)
    expect(JSON.stringify(provider.body())).toContain('真实插件技能快照')
    // 真实 HTTP 服务重启后，直接输入斜杠命令和模型收到的快照一致。
    const listener = createServer().listen(0, '127.0.0.1')
    await once(listener, 'listening')
    const port = (listener.address() as AddressInfo).port
    await new Promise<void>((r) => listener.close(() => r()))
    const server = spawn(process.execPath, ['apps/server/src/index.ts'], {
      env: {
        ...process.env,
        ...env,
        AGENT_PORT: String(port),
        AGENT_PROVIDER: 'compatible',
        AGENT_MODEL: 'fixture',
        AGENT_BASE_URL: provider.url,
        AGENT_API_KEY: 'FIXTURE_ONLY',
        AGENT_PROFILE: '',
        AGENT_WORKSPACE_MODE: 'off',
        AGENT_WORKSPACE: '',
        AGENT_PROFILES_FILE: '',
        AGENT_MCP_CONFIG: '',
        AGENT_SKILLS_DIR: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let logs = ''
    server.stdout.on('data', (b) => (logs += String(b)))
    server.stderr.on('data', (b) => (logs += String(b)))
    const post = (path: string, value: unknown) =>
      fetch('http://127.0.0.1:' + port + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(value),
      })
    try {
      await expect.poll(() => logs.includes('Agent Workbench http'), { timeout: 20_000 }).toBe(true)
      const apiSession = (await (await post('/api/sessions', {})).json()) as { id: string }
      const apiResult = await post('/api/sessions/' + apiSession.id + '/chat', {
        action: 'send',
        text: '/plugin-quality-review HTTP 审查',
        searchMode: 'off',
      })
      expect(apiResult.status, await apiResult.clone().text()).toBe(200)
      await apiResult.text()
      expect(JSON.stringify(provider.body())).toContain('真实插件技能快照')
      expect(JSON.stringify(provider.body())).toContain('HTTP 审查')
    } finally {
      if (server.exitCode === null) {
        const exited = once(server, 'exit')
        server.kill('SIGTERM')
        await exited
      }
    }
    // 已预览的 MCP 变化后拒绝更新，原 desired/active 版本不变。
    const preview = await restart.previewPlugin(prepare({ ...manifest, version: '1.0.1' }))
    state = await restart.state()
    await writeFile(
      trusted,
      JSON.stringify({ servers: [{ ...definition, env: { CHANGED: 'true' } }] })
    )
    await expect(
      restart.change({
        ...install,
        action: 'update',
        token: preview.token,
        digest: preview.digest,
        previousDigest: p.digest,
        revision: state.revision,
        mcpConfirmed: true,
      })
    ).rejects.toThrow()
    expect((await restart.state()).revision).toBe(state.revision)
    await writeFile(trusted, trustedContent)
    state = await restart.change({
      kind: 'plugin',
      action: 'disable',
      name: p.name,
      digest: p.digest,
      revision: state.revision,
      confirmed: true,
    })
    expect(state.plugins).toMatchObject([{ active: true, enabled: false }])
    const disabled = await ManagedInstallations.open(env)
    current = await openEnvironment(env, disabled.active)
    expect(current.harness.management.commands.some((c) => c.id === 'plugin-quality-review')).toBe(
      false
    )
    expect(current.tools['mcp_plugin-fixture_inspect']).toBeUndefined()
    await current.close()
    current = undefined
    await expect(
      disabled.change({
        kind: 'plugin',
        action: 'enable',
        name: p.name,
        digest: p.digest,
        revision: state.revision,
        confirmed: true,
      })
    ).rejects.toThrow('独立确认')
    state = await disabled.change({
      kind: 'plugin',
      action: 'uninstall',
      name: p.name,
      digest: p.digest,
      revision: state.revision,
      confirmed: true,
    })
    expect(state.plugins).toEqual([])
    expect(store.events('s', run.id)).toEqual(expect.arrayContaining(events))
    const scoped = await disabled.previewPlugin(prepare(), 'trusted-project')
    state = await disabled.change({
      ...install,
      name: scoped.name,
      digest: scoped.digest,
      token: scoped.token,
      revision: state.revision,
      mcpConfirmed: true,
    })
    const project = await ManagedInstallations.open(env)
    const beforeScope = await readFile(marker, 'utf8')
    current = await openEnvironment(
      { ...env, AGENT_WORKSPACE_SCOPE: 'other-project' },
      project.active
    )
    expect(current.harness.management.commands).toEqual([])
    expect(current.tools['mcp_plugin-fixture_inspect']).toBeUndefined()
    await current.close()
    current = undefined
    expect(await readFile(marker, 'utf8')).toBe(beforeScope)
    current = await openEnvironment(
      { ...env, AGENT_WORKSPACE_SCOPE: 'trusted-project' },
      project.active
    )
    expect(current.harness.management.commands.some((c) => c.id === 'plugin-quality-review')).toBe(
      true
    )
    expect(current.tools['mcp_plugin-fixture_inspect']).toBeDefined()
    expect((await readFile(marker, 'utf8')).length).toBeGreaterThan(beforeScope.length)
  } finally {
    await current?.close()
    store.close()
    await provider.close()
    await rm(dir, { recursive: true, force: true })
  }
}, 60_000)
