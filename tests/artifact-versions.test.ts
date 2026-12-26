import { it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Hono } from 'hono'
import { MockLanguageModelV4 } from 'ai/test'
import { simulateReadableStream } from 'ai'
import { AppStore } from '@agent-workbench/core/storage/index'
import {
  createArtifact,
  createDocumentArtifact,
  listArtifacts,
  readArtifact,
  listArtifactVersions,
  readArtifactVersion,
  updateArtifact,
} from '@agent-workbench/core/storage/artifacts'
import { artifactMaxVersions, type ArtifactVersionList } from '@agent-workbench/protocol/artifacts'
import type { Session } from '@agent-workbench/protocol/api'
import { guardedTools } from '@agent-workbench/core/tools/effect-guard'
import { streamChat, type Environment } from '@agent-workbench/core/agent/chat'
import { artifactTools } from '../packages/core/src/tools/artifacts.ts'
import { mountChat } from '../apps/server/src/chat.ts'
import { startWebModel } from './fixtures/web-model.ts'
import { pdfFixture } from './fixtures/documents.ts'

it('SQLite 旧版本与 CAS 同一事务：回滚、历史缺失不补造、版本上限及级联删除', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-versions-')),
    db = join(dir, 'db')
  let store = new AppStore(db)
  try {
    store.ensureSession('s', 'scope')
    store.ensureSession('other', 'scope')
    const run = store.start('s', '生成')
    const file = createArtifact(store, run, { name: '报告.md', content: 'version one' })
    store.complete(run, run.messages)
    // 模拟升级前已经覆盖的历史，不创建不存在的快照。
    store.db
      .prepare('UPDATE artifacts SET version=4,content=? WHERE id=?')
      .run('legacy current', file.id)
    expect(listArtifactVersions(store, 's', file.id)).toMatchObject({
      currentVersion: 4,
      versions: [{ version: 4, current: true }],
    })
    expect(() => readArtifactVersion(store, 's', file.id, 1)).toThrow()
    expect(() =>
      updateArtifact(store, 's', file.id, { expectedVersion: 3, content: 'stale' })
    ).toThrow()
    store.db.exec(
      "CREATE TRIGGER reject_artifact_update BEFORE UPDATE OF content ON artifacts BEGIN SELECT RAISE(ABORT,'fixture'); END"
    )
    expect(() =>
      updateArtifact(store, 's', file.id, { expectedVersion: 4, content: 'cannot commit' })
    ).toThrow()
    expect(listArtifactVersions(store, 's', file.id).versions).toHaveLength(1)
    expect(readArtifact(store, 's', file.id).content).toBe('legacy current')
    store.db.exec('DROP TRIGGER reject_artifact_update')
    const updated = updateArtifact(store, 's', file.id, {
      expectedVersion: 4,
      content: 'new current',
    })
    expect(updated.version).toBe(5)
    expect(readArtifactVersion(store, 's', file.id, 4).content).toBe('legacy current')
    expect(readArtifactVersion(store, 's', file.id, 5).content).toBe('new current')
    expect(() => readArtifactVersion(store, 'other', file.id, 4)).toThrow()
    expect(() => listArtifactVersions(store, 'other', file.id)).toThrow()
    store.close()
    store = new AppStore(db)
    expect(
      listArtifactVersions(store, 's', file.id).versions.map((v) => [v.version, v.current])
    ).toEqual([
      [5, true],
      [4, false],
    ])
    let version = 5
    for (let index = 2; index < artifactMaxVersions; index++)
      version = updateArtifact(store, 's', file.id, {
        expectedVersion: version,
        content: 'revision ' + index,
      }).version
    expect(listArtifactVersions(store, 's', file.id).versions).toHaveLength(artifactMaxVersions)
    expect(() =>
      updateArtifact(store, 's', file.id, { expectedVersion: version, content: 'overflow' })
    ).toThrow('版本上限')
    expect(readArtifactVersion(store, 's', file.id, 4).content).toBe('legacy current')
    store.forkSession('s', 'branch')
    expect(listArtifacts(store, 'branch')).toEqual([])
    expect(() => readArtifactVersion(store, 'branch', file.id, 4)).toThrow()
    store.updateSession('s', { archived: true })
    expect(readArtifactVersion(store, 's', file.id, 4).content).toBe('legacy current')
    expect(() =>
      updateArtifact(store, 's', file.id, { expectedVersion: version, content: 'archived' })
    ).toThrow()
    store.deleteSession('s')
    expect(store.db.prepare('SELECT count(*) AS n FROM artifact_versions').get()?.n).toBe(0)
  } finally {
    store.close()
    await rm(dir, { recursive: true, force: true })
  }
})

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 2, text: 2, reasoning: 0 },
}
const env: Environment = { tools: {}, policy: {}, close: async () => {} }
function updateModel(id: string, expectedVersion: number, content: string) {
  return new MockLanguageModelV4({
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [
          {
            type: 'tool-call',
            toolCallId: 'edit-1',
            toolName: 'artifact_update',
            input: JSON.stringify({ id, expectedVersion, content }),
          },
          { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage },
        ],
      }),
    }),
  })
}
function finishModel() {
  return new MockLanguageModelV4({
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [
          { type: 'text-start', id: 't' },
          { type: 'text-delta', id: 't', delta: '已结束' },
          { type: 'text-end', id: 't' },
          { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage },
        ],
      }),
    }),
  })
}
it('真实 SDK 产物修改仍需批准；拒绝、重复工具效果和过期版本均不新增历史', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-version-approval-')),
    db = join(dir, 'db')
  let store = new AppStore(db)
  try {
    store.ensureSession('s', 'scope')
    let run = store.start('s', '生成')
    const file = createArtifact(store, run, { name: 'report.txt', content: 'one' })
    store.complete(run, run.messages)
    run = store.start('s', '修改')
    expect(
      (await streamChat(store, run, updateModel(file.id, 1, 'two'), env, 64000, () => {})).status
    ).toBe('awaiting')
    expect(listArtifactVersions(store, 's', file.id).versions).toHaveLength(1)
    store.decide('s', store.pending(run.id)[0].id, true)
    store.close()
    store = new AppStore(db)
    run = store.claim('s')
    expect((await streamChat(store, run, finishModel(), env, 64000, () => {})).status).toBe(
      'completed'
    )
    expect(readArtifactVersion(store, 's', file.id, 1).content).toBe('one')
    expect(readArtifactVersion(store, 's', file.id, 2).content).toBe('two')
    run = store.start('s', '拒绝修改')
    expect(
      (await streamChat(store, run, updateModel(file.id, 2, 'denied'), env, 64000, () => {})).status
    ).toBe('awaiting')
    store.decide('s', store.pending(run.id)[0].id, false)
    expect(
      (await streamChat(store, store.claim('s'), finishModel(), env, 64000, () => {})).status
    ).toBe('completed')
    expect(listArtifactVersions(store, 's', file.id).versions).toHaveLength(2)
    run = store.start('s', '过期修改')
    expect(
      (await streamChat(store, run, updateModel(file.id, 1, 'stale'), env, 64000, () => {})).status
    ).toBe('awaiting')
    store.decide('s', store.pending(run.id)[0].id, true)
    expect(
      (await streamChat(store, store.claim('s'), finishModel(), env, 64000, () => {})).status
    ).toBe('completed')
    expect(listArtifactVersions(store, 's', file.id).versions).toHaveLength(2)
    run = store.start('s', '验证效果缓存')
    const guarded = guardedTools(
      artifactTools(store, run),
      store,
      run.id,
      {},
      new AbortController()
    )
    const input = { id: file.id, expectedVersion: 2, content: 'three' },
      options = { toolCallId: 'repeat', messages: [], context: {} }
    const first = await guarded.artifact_update.execute!(input, options)
    expect(first).toMatchObject({ ok: true, artifact: { version: 3 } })
    expect(await guarded.artifact_update.execute!(input, options)).toEqual(first)
    expect(
      store.events('s', run.id).filter((event) => event.type === 'tool.completed')
    ).toHaveLength(1)
    expect(listArtifactVersions(store, 's', file.id).versions).toHaveLength(3)
    expect(readArtifactVersion(store, 's', file.id, 2).content).toBe('two')
  } finally {
    store.close()
    await rm(dir, { recursive: true, force: true })
  }
})

it('真实 Hono/SDK：版本接口、精确下载、同会话引用和历史重发快照，二进制与无效引用拒绝启动', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-version-http-')),
    provider = await startWebModel(),
    previous = process.env
  process.env = {
    ...previous,
    AGENT_DATA_DIR: dir,
    AGENT_PROFILES_FILE: '',
    AGENT_PROVIDER: 'compatible',
    AGENT_MODEL: 'fixture',
    AGENT_BASE_URL: provider.url,
    AGENT_API_KEY: 'MOCK_ONLY',
    AGENT_PROFILE: '',
    AGENT_PRESET: 'general',
    AGENT_WORKSPACES_FILE: '',
    AGENT_WORKSPACE: '',
    AGENT_WORKSPACE_MODE: 'off',
    AGENT_WORKSPACE_ID: '',
    AGENT_MCP_CONFIG: '',
    AGENT_MCP_INSTALL_FILE: '',
    AGENT_SKILLS_DIR: '',
    AGENT_EXTENSIONS: '',
    AGENT_PERMISSIONS: '',
    AGENT_SEARCH_PROVIDER: 'none',
  }
  const store = new AppStore(),
    app = new Hono()
  app.onError((_, c) => c.json({ error: 'invalid' }, 400))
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
  try {
    web = await mountChat(app, store)
    const make = async () => (await (await request('/api/sessions', {})).json()) as Session
    const one = await make(),
      other = await make()
    const run = store.start(one.id, '生成初始产物')
    const file = createArtifact(store, run, { name: 'report.md', content: 'OLD_SNAPSHOT_UNIQUE' })
    const large1 = createArtifact(store, run, {
      name: 'large-one.txt',
      content: 'A'.repeat(30_000),
    })
    const large2 = createArtifact(store, run, {
      name: 'large-two.txt',
      content: 'B'.repeat(20_000),
    })
    const empty = createArtifact(store, run, { name: 'empty.txt', content: '' })
    const binary = createDocumentArtifact(store, run, {
      name: 'report.pdf',
      mediaType: 'application/pdf',
      bytes: pdfFixture(),
    })
    store.complete(run, [...run.messages, { role: 'assistant', content: '已生成' }])
    const artifacts = (id: string) => '/api/sessions/' + id + '/artifacts'
    const root = artifacts(one.id) + '/' + file.id
    expect((await request(root, { expectedVersion: 1, content: 'CURRENT_UNIQUE' })).ok).toBe(true)
    expect((await request(root, { expectedVersion: 1, content: 'STALE' })).status).toBe(409)
    const history = (await (await request(root + '/versions')).json()) as ArtifactVersionList
    expect(history.versions.map((v) => [v.version, v.current])).toEqual([
      [2, true],
      [1, false],
    ])
    expect(await (await request(root + '/versions/1')).json()).toMatchObject({
      version: 1,
      content: 'OLD_SNAPSHOT_UNIQUE',
    })
    const download = await request(root + '/versions/1/download')
    expect(await download.text()).toBe('OLD_SNAPSHOT_UNIQUE')
    expect(download.headers.get('content-type')).toContain('text/plain')
    expect(download.headers.get('content-disposition')).toContain('attachment')
    expect(download.headers.get('x-content-type-options')).toBe('nosniff')
    expect((await request(root + '/versions/999')).status).toBe(409)
    expect((await request(artifacts(other.id) + '/' + file.id + '/versions')).status).toBe(409)
    const bRoot = artifacts(one.id) + '/' + binary.id
    expect((await request(bRoot + '/versions')).status).toBe(409)
    expect((await request(bRoot + '/versions/1/download')).status).toBe(409)
    expect((await request(bRoot, { expectedVersion: 1, content: 'not pdf' })).status).toBe(409)
    const bDownload = await request(bRoot + '/download')
    expect(Buffer.from(await bDownload.arrayBuffer())).toEqual(pdfFixture())
    const chat = (id: string, refs: unknown, extra = {}) =>
      request('/api/sessions/' + id + '/chat', {
        action: 'send',
        text: '',
        chatMode: 'chat',
        artifactReferences: refs,
        ...extra,
      })
    const ref = { id: file.id, version: 1 }
    const before = store.listRuns(one.id).length
    expect((await chat(other.id, [ref])).status).toBe(409)
    expect((await chat(one.id, [{ id: file.id, version: 9 }])).status).toBe(409)
    expect((await chat(one.id, [{ id: binary.id, version: 1 }])).status).toBe(409)
    expect((await chat(one.id, [{ id: empty.id, version: 1 }])).status).toBe(409)
    expect((await chat(one.id, [ref, ref])).status).toBe(409)
    expect((await chat(one.id, [{ ...ref, content: 'FORGED' }])).status).toBe(400)
    expect(
      (
        await chat(one.id, [ref], {
          attachments: [1, 2, 3].map((i) => ({ name: 'a' + i + '.txt', data: 'YQ==' })),
        })
      ).status
    ).toBe(400)
    expect(
      (
        await chat(one.id, [
          { id: large1.id, version: 1 },
          { id: large2.id, version: 1 },
        ])
      ).status
    ).toBe(409)
    expect(store.listRuns(one.id)).toHaveLength(before)
    expect(store.listRuns(other.id)).toEqual([])
    expect(provider.messages()).toEqual([])
    // 发送选定的不可变旧版本，不因当前版本已变更而读取新内容。
    const sent = await chat(one.id, [ref])
    expect(sent.ok).toBe(true)
    await sent.text()
    expect(JSON.stringify(provider.messages())).toContain('OLD_SNAPSHOT_UNIQUE')
    expect(JSON.stringify(provider.messages())).not.toContain('CURRENT_UNIQUE')
    const detail = (await (await request('/api/sessions/' + one.id)).json()) as Session
    const visible = detail.history.find((e) =>
      e.attachments?.some((a) => a.artifactReference?.id === file.id)
    )!
    expect(visible.attachments?.[0]).toMatchObject({
      artifactReference: ref,
      textPreview: 'OLD_SNAPSHOT_UNIQUE',
    })
    const branch = await request('/api/sessions/' + one.id + '/fork', {
      before: visible.messageIndex,
    })
    expect(branch.status).toBe(201)
    const fork = (await branch.json()) as {
      session: Session
      draftAttachments: { name: string; data: string }[]
    }
    expect(Buffer.from(fork.draftAttachments[0].data, 'base64').toString()).toBe(
      'OLD_SNAPSHOT_UNIQUE'
    )
    expect(listArtifacts(store, fork.session.id)).toEqual([])
    const expected = store.listRuns(one.id)[0]?.id
    // 排队引用仍按原不可变版本；前一轮状态独立核验。
    expect((await request(root, { expectedVersion: 2, content: 'LATEST_UNIQUE' })).ok).toBe(true)
    const queued = await chat(one.id, [ref], { expectedCompletedRun: expected })
    expect(queued.ok).toBe(true)
    await queued.text()
    expect(JSON.stringify(provider.messages())).not.toContain('LATEST_UNIQUE')
    expect(
      (
        await chat(one.id, [{ id: file.id, version: 99 }], {
          expectedCompletedRun: store.listRuns(one.id)[0]?.id,
        })
      ).status
    ).toBe(409)
    expect(readArtifact(store, one.id, file.id).content).toBe('LATEST_UNIQUE')
  } finally {
    await web?.close()
    if (!web) store.close()
    process.env = previous
    await provider.close()
    await rm(dir, { recursive: true, force: true })
  }
})

it('真实子进程在版本 CAS 已提交而副作用未确认时退出：历史完整，恢复进入待核实并拒绝重放', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-version-crash-')),
    db = join(dir, 'db')
  let store: AppStore | undefined
  try {
    execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import { AppStore } from '@agent-workbench/core/storage/index';
      import { createArtifact, updateArtifact } from '@agent-workbench/core/storage/artifacts';
      const store=new AppStore(process.argv[1]);
      store.ensureSession('s','scope');
      const r=store.start('s','生成');
      const file=createArtifact(store,r,{name:'crash.txt',content:'one'});
      store.complete(r,r.messages);
      const run=store.start('s','修改');
      const input={id:file.id,expectedVersion:1,content:'two'};
      if(store.claimEffect(run.id,'write','artifact_update',input).kind!=='execute')process.exit(2);
      updateArtifact(store,'s',file.id,{expectedVersion:1,content:'two'},run);
      process.exit(0);
    `,
        db,
      ],
      { stdio: 'pipe' }
    )
    store = new AppStore(db)
    const file = listArtifacts(store, 's')[0]
    expect(file.version).toBe(2)
    expect(readArtifactVersion(store, 's', file.id, 1).content).toBe('one')
    expect(readArtifactVersion(store, 's', file.id, 2).content).toBe('two')
    expect(store.claim('s').status).toBe('reconcile')
    const reopened = store
    expect(() => reopened.start('s', '不能重放')).toThrow()
    expect(listArtifactVersions(store, 's', file.id).versions).toHaveLength(2)
  } finally {
    store?.close()
    await rm(dir, { recursive: true, force: true })
  }
})
