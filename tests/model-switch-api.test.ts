import { expect, it } from 'vitest'
import { Hono } from 'hono'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mountChat } from '../apps/server/src/chat.ts'
import { AppStore } from '@agent-workbench/core/storage/index'
import type { Listing, Session, SessionLineage } from '@agent-workbench/protocol/api'
import { startWebModel } from './fixtures/web-model.ts'

it('实际 Hono API：跨 Provider 文本历史、只读配置、并发独立分支、审批隔离和确认过期', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'aw-switch-')),
    provider = await startWebModel()
  const profiles = join(folder, 'models.json')
  const config = [
    {
      id: 'old',
      provider: 'compatible',
      model: 'old-model',
      baseURL: provider.url,
      apiKeyEnv: 'AW_FIXTURE_KEY',
      supportsImages: true,
    },
    {
      id: 'new',
      provider: 'compatible',
      model: 'new-model',
      baseURL: provider.url,
      apiKeyEnv: 'AW_FIXTURE_KEY',
    },
    {
      id: 'cross',
      provider: 'openai',
      model: 'cross-model',
      baseURL: provider.url,
      apiKeyEnv: 'AW_FIXTURE_KEY',
    },
  ]
  const previousEnv = process.env
  process.env = {
    ...previousEnv,
    AGENT_DATA_DIR: folder,
    AGENT_PROFILES_FILE: profiles,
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
    AGENT_SEARCH_PROVIDER: 'none',
    AGENT_SETTINGS_FILE: '',
    AW_FIXTURE_KEY: 'MOCK_ONLY',
  }
  await writeFile(profiles, JSON.stringify({ default: 'old', profiles: config }))
  const store = new AppStore(),
    app = new Hono()
  app.onError((error, c) => c.json({ error: error.message }, 400))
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
  try {
    web = await mountChat(app, store)
    const listing = async () => (await (await request('/api/sessions')).json()) as Listing
    const confirmation = async (id: string) =>
      (await listing()).profiles!.find((p) => p.id === id)!.switchKey
    const create = async () =>
      (await (await request('/api/sessions', { profile: 'old' })).json()) as Session
    const source = await create(),
      url = '/api/sessions/' + source.id
    const chat = await request(url + '/chat', {
      action: 'send',
      text: '只继承文本',
      chatMode: 'chat',
    })
    expect(chat.ok).toBe(true)
    await chat.text()
    await request(url + '/metadata', { title: '独立标题' })
    const original = store.history(source.id),
      originalRequest = provider.body()
    const crossKey = await confirmation('cross')
    const branchResponse = await request(url + '/switch-model', {
      profile: 'cross',
      confirmation: crossKey,
    })
    expect(branchResponse.status).toBe(201)
    const branch = (await branchResponse.json()) as Session
    expect(branch).toMatchObject({
      parentSession: source.id,
      profile: 'cross',
      runs: [],
      state: { status: 'idle' },
    })
    expect(store.history(branch.id)).toEqual(original)
    expect(provider.body()).toBe(originalRequest)
    const next = await request('/api/sessions/' + branch.id + '/chat', {
      action: 'send',
      text: '第二轮',
      chatMode: 'chat',
    })
    expect(next.ok).toBe(true)
    await next.text()
    expect(provider.body().model).toBe('cross-model')
    expect(JSON.stringify(provider.messages())).toContain('只继承文本')
    expect(store.history(source.id)).toEqual(original)
    const forkResponse = await request(url + '/fork', { before: 0 })
    expect(forkResponse.status).toBe(201)
    const fork = (await forkResponse.json()) as { session: Session }
    const forkId = fork.session.id
    const lineage = async (id: string) =>
      (await (await request('/api/sessions/' + id + '/lineage')).json()) as SessionLineage
    const initialTree = await lineage(branch.id)
    expect(initialTree.root).toBe(source.id)
    expect(initialTree.nodes.find((n) => n.id === forkId)).toMatchObject({
      parentSession: source.id,
      parentMessage: 0,
      model: 'old-model',
    })
    expect(initialTree.nodes.find((n) => n.id === branch.id)).toMatchObject({
      parentSession: source.id,
      profile: 'cross',
      model: 'cross-model',
    })
    expect(JSON.stringify(initialTree)).not.toContain('只继承文本')
    expect(JSON.stringify(initialTree)).not.toContain('safetyScope')
    expect(store.listRuns(forkId)).toHaveLength(0)
    const key = await confirmation('new')
    const beforeCount = (await listing()).sessions.length
    expect(
      (await request(url + '/switch-model', { profile: 'new', confirmation: '0'.repeat(64) }))
        .status
    ).toBe(409)
    expect((await listing()).sessions.length).toBe(beforeCount)
    const both = await Promise.all([
      request(url + '/switch-model', { profile: 'new', confirmation: key }),
      request(url + '/switch-model', { profile: 'new', confirmation: key }),
    ])
    expect(both.map((r) => r.status)).toEqual([201, 201])
    const children = await Promise.all(both.map((r) => r.json() as Promise<Session>))
    expect(children[0].id).not.toBe(children[1].id)
    expect(children.every((c) => c.parentSession === source.id && c.runs?.length === 0)).toBe(true)
    const busy = await request('/api/sessions/' + branch.id + '/chat', {
      action: 'send',
      text: '并发请求',
      chatMode: 'chat',
    })
    expect(busy.ok).toBe(true)
    // 真实已启动 SSE 尚未完成时，拒绝另一个模型分支请求。
    expect(
      (
        await request('/api/sessions/' + branch.id + '/switch-model', {
          profile: 'new',
          confirmation: key,
        })
      ).status
    ).toBe(409)
    await busy.text()

    const settings = await request('/api/settings/models', {
      default: 'old',
      profiles: config.map((p) => (p.id === 'old' ? { ...p, model: 'changed-model' } : p)),
    })
    expect(settings.ok).toBe(true)
    expect(await (await request(url)).json()).toMatchObject({
      readOnly: true,
      canSwitchModel: true,
    })
    const readonly = await request(url + '/switch-model', {
      profile: 'new',
      confirmation: await confirmation('new'),
    })
    expect(readonly.status).toBe(201)
    const readonlyChild = (await readonly.json()) as Session
    expect(readonlyChild.readOnly).toBe(false)
    expect(store.history(readonlyChild.id)).toEqual(original)
    expect(store.listRuns(readonlyChild.id)).toEqual([])
    expect((await lineage(readonlyChild.id)).nodes.find((n) => n.id === source.id)).toMatchObject({
      readOnly: true,
      profile: 'old',
    })
    expect(
      (await lineage(readonlyChild.id)).nodes.find((n) => n.id === source.id)?.model
    ).toBeUndefined()
    await request('/api/sessions/' + forkId + '/metadata', { archived: true })
    expect((await lineage(branch.id)).nodes.find((n) => n.id === forkId)).toMatchObject({
      archived: true,
      readOnly: true,
    })
    expect((await request(url + '/delete', {})).ok).toBe(true)
    const orphan = await lineage(branch.id)
    expect(orphan.missingParent).toBe(source.id)
    expect(orphan.root).toBeUndefined()
    expect(orphan.nodes.some((n) => n.id === source.id)).toBe(false)
    expect(orphan.nodes.some((n) => n.id === forkId)).toBe(true)
    expect((await request(url + '/lineage')).ok).toBe(false)
  } finally {
    await web?.close()
    if (!web) store.close()
    process.env = previousEnv
    await provider.close()
    await rm(folder, { recursive: true, force: true })
  }
}, 30000)
