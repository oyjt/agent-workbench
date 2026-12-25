import { it, expect } from 'vitest'
import { createServer } from 'node:net'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { spawn } from 'node:child_process'
import { mkdtemp, mkdir, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startWebModel } from './fixtures/web-model.ts'
import type { Session, Settings } from '@agent-workbench/protocol/api'

it('无模型可启动设置，模型目录和多工作区即时生效，凭据不会返回客户端', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-catalog-')),
    provider = await startWebModel()
  const one = join(dir, 'one'),
    two = join(dir, 'two')
  await mkdir(one)
  await mkdir(two)
  const listener = createServer().listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const port = (listener.address() as AddressInfo).port
  await new Promise<void>((r) => listener.close(() => r()))
  const child = spawn(process.execPath, ['apps/server/src/index.ts'], {
    env: {
      ...process.env,
      AGENT_PORT: String(port),
      AGENT_DATA_DIR: dir,
      AGENT_MODEL: '',
      AGENT_PROFILES_FILE: '',
      AGENT_WORKSPACES_FILE: '',
      AGENT_PROFILE: '',
      AGENT_WORKSPACE_ID: '',
      AGENT_WORKSPACE_MODE: 'off',
      AGENT_WORKSPACE: '',
      AGENT_WORKSPACE_COMMANDS: '',
      AGENT_TRUST_WORKSPACE_COMMANDS: '',
      AGENT_MCP_CONFIG: '',
      AGENT_SKILLS_DIR: '',
      AGENT_PERMISSIONS: '',
      TEST_API_KEY: 'DO-NOT-RETURN-ME',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let logs = ''
  child.stdout.on('data', (b) => (logs += String(b)))
  child.stderr.on('data', (b) => (logs += String(b)))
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
  try {
    const end = Date.now() + 25000
    while (!logs.includes('Agent Workbench http') && Date.now() < end)
      await new Promise((r) => setTimeout(r, 50))
    expect(logs).toContain('Agent Workbench http')
    expect(((await (await request('/api/settings')).json()) as Settings).models.profiles).toEqual(
      []
    )
    const model = {
      id: 'local',
      label: '本地模型',
      provider: 'compatible',
      model: 'fake',
      baseURL: provider.url,
      apiKeyEnv: 'TEST_API_KEY',
      supportsImages: true,
    }
    const saved = await request('/api/settings/models', { default: 'local', profiles: [model] })
    expect(saved.ok).toBe(true)
    expect(await saved.text()).not.toContain('DO-NOT-RETURN-ME')
    const workspace = {
      default: 'one',
      workspaces: [
        { id: 'one', label: '项目甲', root: one, mode: 'read-only' },
        { id: 'two', label: '项目乙', root: two, mode: 'read-only' },
      ],
    }
    expect((await request('/api/settings/workspaces', workspace)).ok).toBe(true)
    expect(
      JSON.parse(await readFile(join(dir, 'models.json'), 'utf8')).profiles[0]
    ).not.toHaveProperty('apiKey')
    const session = (await (
      await request('/api/sessions', { profile: 'local', workspace: 'two' })
    ).json()) as Session
    expect(session.workspaceInfo).toMatchObject({ id: 'two', root: two, mode: 'read-only' })
    expect(session.model).toMatchObject({ id: 'local', model: 'fake' })
    expect(
      (await request('/api/sessions', { profile: 'local', workspace: 'two', root: '/outside' }))
        .status
    ).toBe(400)
    const streamed = await request('/api/sessions/' + session.id + '/chat', {
      action: 'send',
      text: '你好',
    })
    expect(streamed.ok).toBe(true)
    expect(await streamed.text()).toContain('已处理')
    const png =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/r1sAAAAASUVORK5CYII='
    const attached = await request('/api/sessions/' + session.id + '/chat', {
      action: 'send',
      text: '分析附件',
      attachments: [
        { name: '需求.md', data: Buffer.from('真实附件内容').toString('base64') },
        { name: 'pixel.png', data: png },
      ],
    })
    expect(attached.ok).toBe(true)
    await attached.text()
    expect(JSON.stringify(provider.messages())).toContain('真实附件内容')
    expect(JSON.stringify(provider.messages())).toContain('data:image/png;base64,' + png)
    const history = (await (await request('/api/sessions/' + session.id)).json()) as Session
    expect(
      history.history.find((m) => m.text === '分析附件')?.attachments?.map((a) => a.name)
    ).toEqual(['需求.md', 'pixel.png'])
    expect(
      (
        await request('/api/sessions/' + session.id + '/chat', {
          action: 'send',
          text: '无效附件',
          attachments: [{ name: 'fake.png', data: Buffer.from('not png').toString('base64') }],
        })
      ).status
    ).toBe(400)
    const question = await request('/api/sessions/' + session.id + '/chat', {
      action: 'send',
      text: '需要我选择',
    })
    expect(question.ok).toBe(true)
    await question.text()
    const waiting = (await (await request('/api/sessions/' + session.id)).json()) as Session
    const approval = waiting.state.approvals![0]
    expect(approval.tool).toBe('ask_user')
    expect(
      (await request('/api/sessions/' + session.id + '/approval', { id: approval.id, allow: true }))
        .status
    ).toBe(400)
    expect(
      (
        await request('/api/sessions/' + session.id + '/approval', {
          id: approval.id,
          allow: true,
          answer: '方案 B',
        })
      ).ok
    ).toBe(true)
    expect(
      (
        await request('/api/sessions/' + session.id + '/approval', {
          id: approval.id,
          allow: true,
          answer: '方案 B',
        })
      ).ok
    ).toBe(true)
    expect(
      (
        await request('/api/sessions/' + session.id + '/approval', {
          id: approval.id,
          allow: true,
          answer: '方案 A',
        })
      ).status
    ).toBe(400)
    const continuation = await request('/api/sessions/' + session.id + '/chat', {
      action: 'resume',
    })
    expect(continuation.ok).toBe(true)
    expect(await continuation.text()).toContain('已选择：方案 B')
    expect(
      (
        await request('/api/settings/models', {
          default: 'local',
          profiles: [{ ...model, model: 'changed' }],
        })
      ).ok
    ).toBe(true)
    expect(
      ((await (await request('/api/sessions/' + session.id)).json()) as Session).readOnly
    ).toBe(true)
    expect(logs).not.toContain('DO-NOT-RETURN-ME')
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
