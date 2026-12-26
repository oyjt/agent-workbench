import { expect, it } from 'vitest'
import { Hono } from 'hono'
import { mkdtemp, mkdir, writeFile, rm, symlink, link } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { prepareUserContent, inspectUserMessage } from '@agent-workbench/core/agent/attachments'
import { tmpdir } from 'node:os'
import { mountChat } from '../apps/server/src/chat.ts'
import { openEnvironment } from '@agent-workbench/core/agent/environment'
import { AppStore } from '@agent-workbench/core/storage/index'
import type { Session } from '@agent-workbench/protocol/api'
import type { WorkspaceFilePreview } from '@agent-workbench/protocol/attachments'
import { startWebModel } from './fixtures/web-model.ts'

it('真实工作区 API：冻结会话、权限与文件边界，浏览零模型调用；引用版本拒绝、历史快照和排队 CAS', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'aw-workspace-browser-'))
  const provider = await startWebModel()
  const workspace = join(folder, 'project'),
    other = join(folder, 'other')
  await mkdir(join(workspace, 'src'), { recursive: true })
  await mkdir(other)
  await writeFile(join(workspace, 'src', 'index.ts'), 'export const value = "first-version"\n')
  await writeFile(join(workspace, 'asked.txt'), 'ASKED-TEXT')
  await writeFile(join(workspace, 'denied.txt'), 'DENIED-TEXT')
  await writeFile(join(workspace, '.env'), 'HIDDEN-TEXT')
  await writeFile(join(workspace, 'credential.txt'), 'SECRET-NAME')
  await writeFile(join(workspace, 'config.txt'), 'api_key: fake_credential_123456789')
  await writeFile(join(workspace, 'binary.txt'), Buffer.from([0, 1, 2]))
  await writeFile(join(workspace, 'oversize.txt'), 'x'.repeat(65537))
  await writeFile(join(workspace, 'large.txt'), 'x'.repeat(33000))
  await writeFile(join(other, 'foreign.txt'), 'OUTSIDE-ROOT')
  await symlink(join(other, 'foreign.txt'), join(workspace, 'linked.txt'))
  await link(join(other, 'foreign.txt'), join(workspace, 'hardlink.txt'))
  const prev = process.env
  process.env = {
    ...prev,
    AGENT_DATA_DIR: folder,
    AGENT_PROFILES_FILE: '',
    AGENT_WORKSPACES_FILE: join(folder, 'workspaces.json'),
    AGENT_PROVIDER: 'compatible',
    AGENT_MODEL: 'mock',
    AGENT_BASE_URL: provider.url,
    AGENT_API_KEY: 'MOCK_ONLY',
    AGENT_PROFILE: '',
    AGENT_WORKSPACE_ID: '',
    AGENT_WORKSPACE_MODE: 'off',
    AGENT_WORKSPACE: '',
    AGENT_WORKSPACE_COMMANDS: '',
    AGENT_TRUST_WORKSPACE_COMMANDS: '',
    AGENT_MCP_CONFIG: '',
    AGENT_SKILLS_DIR: '',
    AGENT_EXTENSIONS: '',
    AGENT_PRESET: 'general',
    AGENT_SEARCH_PROVIDER: 'none',
    AGENT_PERMISSIONS: JSON.stringify({
      paths: [
        { pattern: 'asked.txt', decision: 'ask' },
        { pattern: 'denied.txt', decision: 'deny' },
      ],
    }),
  }
  await writeFile(
    process.env.AGENT_WORKSPACES_FILE!,
    JSON.stringify({
      default: 'one',
      workspaces: [
        { id: 'one', label: '项目一', root: workspace, mode: 'read-only' },
        { id: 'two', label: '项目二', root: other, mode: 'read-only' },
        { id: 'off', label: '无工作区', mode: 'off' },
      ],
    })
  )
  const store = new AppStore(),
    app = new Hono()
  app.onError((error, c) => c.json({ error: error.message }, 400))
  let web: Awaited<ReturnType<typeof mountChat>> | undefined
  const request = (url: string, body?: unknown) =>
    app.request(
      url,
      body === undefined
        ? {}
        : {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          }
    )
  const create = async (workspaceId = 'one') =>
    (await (await request('/api/sessions', { workspace: workspaceId })).json()) as Session
  const getFile = (id: string, path: string) =>
    request('/api/sessions/' + id + '/workspace/file?path=' + encodeURIComponent(path))
  try {
    web = await mountChat(app, store)
    const session = await create(),
      root = '/api/sessions/' + session.id
    const list = await request(root + '/workspace/files')
    expect(list.ok).toBe(true)
    const listed = await list.json()
    expect(listed).toMatchObject({
      entries: expect.arrayContaining([{ path: 'src', type: 'directory' }]),
    })
    const names = JSON.stringify(listed)
    for (const rejected of [
      'asked.txt',
      'denied.txt',
      '.env',
      'credential.txt',
      'linked.txt',
      'foreign.txt',
    ])
      expect(names).not.toContain(rejected)
    for (const rejected of [
      'asked.txt',
      'denied.txt',
      '.env',
      'credential.txt',
      'linked.txt',
      'hardlink.txt',
      '../other/foreign.txt',
      join(other, 'foreign.txt'),
      'config.txt',
      'binary.txt',
      'oversize.txt',
      'foreign.txt',
    ])
      expect((await getFile(session.id, rejected)).status).toBe(403)
    expect((await request(root + '/workspace/files?directory=../other')).status).toBe(403)
    const distinct = await create('two'),
      off = await create('off')
    expect((await getFile(distinct.id, 'src/index.ts')).status).toBe(403)
    expect((await getFile(off.id, 'src/index.ts')).status).toBe(403)
    const preview = (await (
      await getFile(session.id, 'src/index.ts')
    ).json()) as WorkspaceFilePreview
    expect(preview).toMatchObject({
      path: 'src/index.ts',
      text: 'export const value = "first-version"\n',
      size: Buffer.byteLength('export const value = "first-version"\n'),
    })
    expect(preview.sha256).toMatch(/^[a-f0-9]{64}$/)
    // @ 建议仅字面匹配于冻结工作区、允许路径，未调用模型。
    const suggestion = await request(root + '/workspace/suggest?q=src%2Findex')
    expect(suggestion.ok).toBe(true)
    expect(await suggestion.json()).toMatchObject({ paths: ['src/index.ts'] })
    const all = (await (await request(root + '/workspace/suggest?q=')).json()) as {
      paths: string[]
    }
    expect(all.paths).not.toContain('asked.txt')
    expect(all.paths).not.toContain('denied.txt')
    expect(all.paths).not.toContain('.env')
    expect(all.paths).not.toContain('linked.txt')
    expect((await request(root + '/workspace/suggest?q=..%2Fother')).status).toBe(403)
    expect((await request(root + '/workspace/suggest?q=%2F')).status).toBe(403)
    expect((await request('/api/sessions/' + off.id + '/workspace/suggest?q=index')).status).toBe(
      403
    )
    expect((await (await request(root + '/workspace/suggest?q=%2A')).json()).paths).toEqual([])
    expect(provider.messages()).toEqual([])
    expect(store.listRuns(session.id)).toEqual([])
    expect(
      (
        await request(root + '/chat', {
          action: 'send',
          text: '无实际内容',
          workspaceReferences: [{ path: preview.path, sha256: '0'.repeat(64) }],
        })
      ).status
    ).toBe(409)
    const large = (await (await getFile(session.id, 'large.txt')).json()) as WorkspaceFilePreview
    expect(
      (
        await request(root + '/chat', {
          action: 'send',
          text: '超大引用',
          workspaceReferences: [{ path: large.path, sha256: large.sha256 }],
        })
      ).status
    ).toBe(409)
    const accepted = await request(root + '/chat', {
      action: 'send',
      text: '查看入口',
      chatMode: 'chat',
      workspaceReferences: [{ path: preview.path, sha256: preview.sha256 }],
    })
    expect(accepted.ok).toBe(true)
    await accepted.text()
    expect(JSON.stringify(provider.messages())).toContain('first-version')
    expect(JSON.stringify(provider.messages())).toContain(preview.sha256)
    expect(JSON.stringify(provider.messages())).not.toContain(workspace)
    const actual = (await (await request(root)).json()) as Session
    expect(actual.history.find((e) => e.role === 'user')?.attachments?.[0]).toMatchObject({
      workspaceReference: { path: preview.path, sha256: preview.sha256 },
      textPreview: preview.text,
    })
    const run = actual.runs![0].id,
      previous = provider.body()
    // BOM 单独变化也必须改变内容 SHA，不能当作已确认版本。
    await writeFile(join(workspace, 'src', 'index.ts'), '\uFEFF' + preview.text)
    const bom = (await (await getFile(session.id, 'src/index.ts')).json()) as WorkspaceFilePreview
    expect(bom.text).toBe('\uFEFF' + preview.text)
    expect(bom.size).toBe(preview.size + 3)
    expect(bom.sha256).not.toBe(preview.sha256)
    expect(bom.sha256).toBe(
      createHash('sha256').update(Buffer.from(bom.text, 'utf8')).digest('hex')
    )
    const bomMessage = {
      role: 'user' as const,
      content: await prepareUserContent('BOM', [], false, [bom]),
    }
    const snapshot = inspectUserMessage(bomMessage)
    expect(Buffer.from(snapshot.payloads[0].data, 'base64').toString('utf8')).toBe(bom.text)
    const regenerated = inspectUserMessage({
      role: 'user',
      content: await prepareUserContent('BOM', snapshot.payloads, false),
    })
    expect(regenerated.payloads).toEqual(snapshot.payloads)
    expect(
      (
        await request(root + '/chat', {
          action: 'send',
          text: 'BOM 旧版本',
          expectedCompletedRun: run,
          workspaceReferences: [{ path: preview.path, sha256: preview.sha256 }],
        })
      ).status
    ).toBe(409)
    await writeFile(join(workspace, 'src', 'index.ts'), 'changed-version')
    const stale = await request(root + '/chat', {
      action: 'send',
      text: '排队消息旧版本',
      expectedCompletedRun: run,
      workspaceReferences: [{ path: preview.path, sha256: preview.sha256 }],
    })
    expect(stale.status).toBe(409)
    expect(provider.body()).toBe(previous)
    expect(store.listRuns(session.id)).toHaveLength(1)
    const fork = await request(root + '/fork', {
      before: actual.history.find((e) => e.role === 'user')?.messageIndex,
    })
    expect(fork.status).toBe(201)
    const frozen = (await fork.json()) as {
      session: Session
      draft: string
      draftAttachments: { name: string; data: string }[]
    }
    expect(Buffer.from(frozen.draftAttachments[0].data, 'base64').toString()).toBe(preview.text)
    const resumed = await request('/api/sessions/' + frozen.session.id + '/chat', {
      action: 'send',
      text: frozen.draft,
      attachments: frozen.draftAttachments,
      chatMode: 'chat',
    })
    expect(resumed.ok).toBe(true)
    await resumed.text()
    expect(JSON.stringify(provider.messages())).toContain('first-version')
    expect(JSON.stringify(provider.messages())).not.toContain('changed-version')
    expect(
      (await (await request('/api/sessions/' + frozen.session.id)).json()).responseVersions.sessions
    ).toContain(session.id)
    await request(root + '/metadata', { archived: true })
    expect((await getFile(session.id, 'src/index.ts')).status).toBe(403)
  } finally {
    await web?.close()
    if (!web) store.close()
    process.env = prev
    await provider.close()
    await rm(folder, { recursive: true, force: true })
  }
}, 30000)

it('文件建议只允许现有 glob/list/read 的直接授权，ask 或 deny 均不绕过', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'aw-suggest-policy-'))
  try {
    await writeFile(join(folder, 'safe.txt'), 'test')
    for (const name of ['glob_files', 'list_files', 'read_file']) {
      for (const decision of ['ask', 'deny']) {
        const env = await openEnvironment({
          AGENT_WORKSPACE: folder,
          AGENT_WORKSPACE_MODE: 'read-only',
          AGENT_PERMISSIONS: JSON.stringify({ tools: { [name]: decision } }),
        })
        try {
          await expect(env.harness.workspaceBrowser!.suggest('safe')).rejects.toThrow(
            '没有直接读取权限'
          )
        } finally {
          await env.close()
        }
      }
    }
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})
