import { it, expect } from 'vitest'
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink, lstat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import { once } from 'node:events'
import { spawn, type ChildProcess } from 'node:child_process'
import { ManagedInstallations } from '@agent-workbench/core/config/managed-tools'
import { discoverSkills } from '@agent-workbench/core/skills/index'
import type {
  InstallationState,
  SkillInstallPreview,
  InstallationEntry,
  ManagementInfo,
} from '@agent-workbench/protocol/search'
import type { Session, Settings } from '@agent-workbench/protocol/api'

const skill = (name = 'review') =>
  `---\nname: ${name}\ndescription: Code review\n---\nReview scoped changes without executing scripts.\n`
it('受管配置安全检查：链接、未授权路径、篡改摘要、命令包装器、敏感正文与失效版本均拒绝', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-install-safety-'))
  const manifest = join(dir, 'manifest.json'),
    root = join(dir, 'data')
  await mkdir(root)
  const env = { AGENT_DATA_DIR: root, AGENT_MCP_INSTALL_FILE: manifest }
  try {
    const unsafe = {
      servers: [
        {
          name: 'wrapper',
          transport: 'stdio',
          command: '/usr/bin/env',
          args: ['npm', 'install', 'unknown'],
          env: {},
        },
      ],
    }
    await writeFile(manifest, JSON.stringify(unsafe))
    const manager = await ManagedInstallations.open(env)
    expect(await manager.state()).toMatchObject({
      manifestError: expect.any(String),
      candidates: [],
      restartRequired: false,
    })
    await rm(manifest)
    await writeFile(join(dir, 'real.json'), JSON.stringify({ servers: [] }))
    await symlink(join(dir, 'real.json'), manifest)
    expect((await manager.state()).manifestError).toBeTruthy()
    expect(() => manager.previewSkill(skill('bad') + 'API_KEY: sk-123456789012345')).toThrow('敏感')
    expect(() => manager.previewSkill(skill('../outside'))).toThrow()
    expect(() => manager.previewSkill(skill() + String.fromCharCode(0xd800))).toThrow()
    expect(() => manager.previewSkill(skill() + 'a'.repeat(32_000))).toThrow()
    expect(() =>
      manager.previewSkill(skill().replace('name: review', 'name: review\nname: duplicate'))
    ).toThrow()
    const preview = manager.previewSkill(skill()),
      revision = (await manager.state()).revision
    const base = {
      kind: 'skill' as const,
      action: 'install' as const,
      name: preview.name,
      digest: preview.digest,
      content: preview.content,
      revision,
      confirmed: true as const,
    }
    await expect(manager.change({ ...base, digest: '0'.repeat(64) })).rejects.toThrow()
    await expect(
      manager.change({ ...base, content: preview.content + 'changed' })
    ).rejects.toThrow()
    expect(existsSync(join(root, 'managed-tools.json'))).toBe(false)
    const pending = await manager.change(base)
    expect(pending).toMatchObject({
      restartRequired: true,
      skills: [{ name: 'review', active: false, installed: true }],
    })
    expect(manager.active.skills).toEqual([])
    expect((await lstat(join(root, 'managed-tools.json'))).mode & 0o777).toBe(0o600)
    await expect(manager.change(base)).rejects.toThrow()
    await expect(manager.change({ ...base, revision: pending.revision })).rejects.toThrow()
    const catalogFile = join(root, 'managed-tools.json')
    const original = await readFile(catalogFile, 'utf8')
    await rm(catalogFile)
    await writeFile(join(dir, 'outside.json'), original)
    await symlink(join(dir, 'outside.json'), catalogFile)
    await expect(manager.state()).rejects.toThrow()
    await rm(catalogFile)
    await writeFile(catalogFile, original, { mode: 0o600 })

    // External Skill preview freezes actual body, even if description remains unchanged.
    const external = join(dir, 'external'),
      externalDir = join(external, 'review')
    await mkdir(externalDir, { recursive: true })
    await writeFile(join(externalDir, 'SKILL.md'), skill())
    await expect(
      (await ManagedInstallations.open({ ...env, AGENT_SKILLS_DIR: external })).state()
    ).resolves.toMatchObject({ activationError: expect.any(String) })
    const discovered = await discoverSkills(external)
    expect(await discovered.preview('review')).toBe(skill())
    await writeFile(join(externalDir, 'SKILL.md'), skill() + 'changed body')
    await expect(discovered.preview('review')).rejects.toThrow('正文已变化')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('真实 Hono 子进程重启：暂存安装不执行、指纹失效不启动、启动后实际发现、卸载后恢复外部配置', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-install-restart-')),
    marker = join(dir, 'starts')
  const manifest = join(dir, 'manifest.json'),
    profiles = join(dir, 'models.json')
  const external = join(dir, 'external'),
    externalSkill = join(external, 'external-review')
  await mkdir(externalSkill, { recursive: true })
  await writeFile(join(externalSkill, 'SKILL.md'), skill('external-review'))
  const externalMcp = join(dir, 'external.json')
  await writeFile(
    externalMcp,
    JSON.stringify({
      servers: [
        {
          name: 'external',
          transport: 'stdio',
          command: process.execPath,
          args: [fileURLToPath(new URL('./fixtures/management-mcp.ts', import.meta.url))],
          env: {},
        },
      ],
    })
  )
  const originalExternal = await readFile(externalMcp, 'utf8')
  const definition = {
    name: 'managed-fixture',
    transport: 'stdio',
    command: process.execPath,
    args: [fileURLToPath(new URL('./fixtures/managed-mcp.ts', import.meta.url)), marker],
    env: { FIXTURE_SECRET: 'DO_NOT_LEAK_MANIFEST' },
  }
  const original = JSON.stringify({ servers: [definition] })
  await writeFile(manifest, original)
  await writeFile(
    profiles,
    JSON.stringify({
      default: 'local',
      profiles: [
        {
          id: 'local',
          label: 'Local',
          provider: 'compatible',
          model: 'fixture',
          baseURL: 'http://127.0.0.1:9/v1',
          apiKeyEnv: 'AW_INSTALL_FIXTURE_KEY',
        },
      ],
    })
  )
  const listener = createServer().listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const port = (listener.address() as AddressInfo).port
  await new Promise<void>((r) => listener.close(() => r()))
  let child: ChildProcess | undefined,
    logs = ''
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
    AGENT_MCP_CONFIG: externalMcp,
    AGENT_MCP_INSTALL_FILE: manifest,
    AGENT_SKILLS_DIR: external,
    AGENT_EXTENSIONS: '',
    AGENT_PERMISSIONS: '',
    AGENT_SEARCH_PROVIDER: 'none',
    AW_INSTALL_FIXTURE_KEY: 'MOCK_ONLY',
  }
  const request = (path: string, body?: unknown) =>
    fetch(
      'http://127.0.0.1:' + port + path,
      body === undefined
        ? {}
        : {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          }
    )
  async function start() {
    logs = ''
    child = spawn(process.execPath, ['apps/server/src/index.ts'], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    child.stdout?.on('data', (b) => (logs += String(b)))
    child.stderr?.on('data', (b) => (logs += String(b)))
    await expect.poll(() => logs.includes('Agent Workbench http'), { timeout: 20_000 }).toBe(true)
  }
  async function stop() {
    if (child && child.exitCode === null) {
      const exited = once(child, 'exit')
      child.kill('SIGTERM')
      await exited
    }
    child = undefined
  }
  const state = async () =>
    (await (await request('/api/tools/installations')).json()) as InstallationState
  const runtime = async () =>
    (await (await request('/api/tools/management')).json()) as ManagementInfo
  const change = async (
    item: InstallationEntry,
    action: 'install' | 'uninstall',
    revision: string,
    content?: string
  ) => {
    const result = await request('/api/tools/installations/change', {
      kind: item.kind,
      action,
      name: item.name,
      digest: item.digest,
      revision,
      confirmed: true,
      ...(content === undefined ? {} : { content }),
    })
    expect(result.status).toBe(200)
    return (await result.json()) as InstallationState
  }
  const starts = async () =>
    existsSync(marker)
      ? (await readFile(marker, 'utf8')).split('\n').filter((s) => s === 'start').length
      : 0
  try {
    await start()
    const baseline = (await (await request('/api/sessions', {})).json()) as Session
    expect((await runtime()).mcp.map((s) => s.name)).toEqual(['external'])
    const before = await state(),
      candidate = before.candidates[0]
    expect(candidate).toMatchObject({
      name: 'managed-fixture',
      transport: 'stdio',
      active: false,
      installed: false,
    })
    expect(JSON.stringify(before)).not.toMatch(/DO_NOT_LEAK_MANIFEST|managed-mcp\.ts|\/workspace\//)
    expect(await starts()).toBe(0)
    const malformed = await request('/api/tools/installations/change', {
      kind: 'mcp',
      action: 'install',
      name: candidate.name,
      digest: candidate.digest,
      revision: before.revision,
      confirmed: false,
    })
    expect(malformed.status).toBe(400)
    await writeFile(
      manifest,
      JSON.stringify({ servers: [{ ...definition, env: { FIXTURE_SECRET: 'CHANGED' } }] })
    )
    const stale = await request('/api/tools/installations/change', {
      kind: 'mcp',
      action: 'install',
      name: candidate.name,
      digest: candidate.digest,
      revision: before.revision,
      confirmed: true,
    })
    expect(stale.status).toBe(409)
    await writeFile(manifest, original)
    let pending = await change(candidate, 'install', before.revision)
    const response = await request('/api/tools/installations/skills/preview', { content: skill() })
    expect(response.ok).toBe(true)
    const preview = (await response.json()) as SkillInstallPreview
    expect((await state()).skills).toEqual([])
    pending = await change(preview, 'install', pending.revision, preview.content)
    expect(pending).toMatchObject({
      restartRequired: true,
      mcp: [{ name: 'managed-fixture', installed: true, active: false }],
      skills: [{ name: 'review', installed: true, active: false }],
    })
    expect(await starts()).toBe(0)
    expect((await runtime()).skills.map((s) => s.name)).toEqual(['external-review'])
    // 配置重建和新会话不能应用待安装条目。
    const settings = (await (await request('/api/settings')).json()) as Settings
    expect((await request('/api/settings/models', settings.models)).ok).toBe(true)
    expect((await request('/api/sessions', {})).ok).toBe(true)
    expect((await runtime()).mcp.map((s) => s.name)).toEqual(['external'])
    expect(await starts()).toBe(0)
    await stop()
    await writeFile(
      manifest,
      JSON.stringify({ servers: [{ ...definition, env: { FIXTURE_SECRET: 'CHANGED' } }] })
    )
    await start()
    expect(await state()).toMatchObject({
      activationError: expect.any(String),
      restartRequired: true,
    })
    expect(await starts()).toBe(0)
    expect((await runtime()).mcp.map((s) => s.name)).toEqual(['external'])
    await stop()
    await writeFile(manifest, original)
    // 握手失败也保留原工具目录与卸载入口，不循环启动受管工具。
    await writeFile(marker + '.fail', 'fail')
    await start()
    expect(await state()).toMatchObject({
      activationError: expect.any(String),
      restartRequired: true,
    })
    expect((await runtime()).mcp.map((s) => s.name)).toEqual(['external'])
    const failedStarts = await starts()
    expect(failedStarts).toBeGreaterThan(0)
    expect(logs).not.toMatch(/PRIVATE_MCP_FIXTURE_ERROR|DO_NOT_LEAK_MANIFEST/)
    await stop()
    await rm(marker + '.fail')
    await start()
    const active = await state()
    expect(active).toMatchObject({
      restartRequired: false,
      mcp: [{ name: 'managed-fixture', active: true, installed: true }],
      skills: [{ name: 'review', active: true, installed: true }],
    })
    expect(await starts()).toBeGreaterThan(failedStarts)
    expect((await runtime()).mcp.map((s) => s.name)).toEqual(['external', 'managed-fixture'])
    expect((await runtime()).skills.map((s) => s.name)).toEqual(['external-review', 'review'])
    expect(
      ((await (await request('/api/sessions/' + baseline.id)).json()) as Session).readOnly
    ).toBe(true)
    const current = (await (await request('/api/sessions', {})).json()) as Session
    expect(await (await request('/api/tools/skills/review?session=' + current.id)).json()).toEqual({
      content: skill(),
    })
    expect(
      (
        await request('/api/tools/installations/change', {
          kind: 'mcp',
          action: 'uninstall',
          name: 'external',
          digest: '0'.repeat(64),
          revision: active.revision,
          confirmed: true,
        })
      ).status
    ).toBe(409)
    let removed = await change(active.mcp[0], 'uninstall', active.revision)
    removed = await change(active.skills[0], 'uninstall', removed.revision)
    expect(removed).toMatchObject({
      restartRequired: true,
      mcp: [{ active: true, installed: false }],
      skills: [{ active: true, installed: false }],
    })
    expect((await runtime()).mcp.map((s) => s.name)).toEqual(['external', 'managed-fixture'])
    const count = await starts()
    await stop()
    await start()
    expect(await state()).toMatchObject({ restartRequired: false, mcp: [], skills: [] })
    expect(await starts()).toBe(count)
    expect((await runtime()).mcp.map((s) => s.name)).toEqual(['external'])
    expect((await runtime()).skills.map((s) => s.name)).toEqual(['external-review'])
    expect(
      ((await (await request('/api/sessions/' + current.id)).json()) as Session).readOnly
    ).toBe(true)
    expect(await readFile(externalMcp, 'utf8')).toBe(originalExternal)
    expect(await readFile(join(externalSkill, 'SKILL.md'), 'utf8')).toBe(skill('external-review'))
    expect(await readFile(marker, 'utf8')).not.toContain('unexpected call')
  } finally {
    await stop()
    await rm(dir, { recursive: true, force: true })
  }
}, 90_000)
