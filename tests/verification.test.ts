import { expect, it } from 'vitest'
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MockLanguageModelV4 } from 'ai/test'
import { simulateReadableStream } from 'ai'
import { AppStore } from '@agent-workbench/core/storage/index'
import { createArtifact } from '@agent-workbench/core/storage/artifacts'
import { Workspace } from '@agent-workbench/core/workspace/index'
import { streamChat, type Environment } from '@agent-workbench/core/agent/chat'
import { evaluateCondition, verifyConditions } from '../packages/core/src/agent/verification.ts'
import type { VerificationCondition } from '@agent-workbench/protocol/run'

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 2, text: 2, reasoning: 0 },
}
type StreamPart =
  Awaited<ReturnType<MockLanguageModelV4['doStream']>>['stream'] extends ReadableStream<infer T>
    ? T
    : never
function model(name?: string, input?: unknown) {
  return new MockLanguageModelV4({
    doStream: async () => ({
      stream: simulateReadableStream<StreamPart>({
        chunks: name
          ? [
              {
                type: 'tool-call',
                toolCallId: 'test-call',
                toolName: name,
                input: JSON.stringify(input),
              },
              { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage },
            ]
          : [
              { type: 'text-start', id: 't' },
              { type: 'text-delta', id: 't', delta: '声称所有任务通过' },
              { type: 'text-end', id: 't' },
              { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage },
            ],
      }),
    }),
  })
}
const emptyEnv: Environment = { tools: {}, policy: {}, close: async () => {} }
const contains = (id: string, path: string, text: string): VerificationCondition => ({
  id,
  title: id,
  kind: 'file_contains',
  path,
  text,
})
const exists = (id: string, path: string): VerificationCondition => ({
  id,
  title: id,
  kind: 'file_exists',
  path,
})

it('真实文件验收，失败和部分完成独立持久化；策略、链接与不可信内容不泄露', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-verify-'))
  const project = join(dir, 'project')
  await mkdir(project)
  const db = join(dir, 'db.sqlite')
  let store = new AppStore(db)
  try {
    await writeFile(join(project, 'actual.txt'), 'actual evidence')
    await writeFile(join(project, '.env'), 'private')
    await writeFile(join(dir, 'outside.txt'), 'outside')
    await symlink(join(dir, 'outside.txt'), join(project, 'link.txt'))
    const workspace = await Workspace.open(project, 'edit')
    const env = {
      ...emptyEnv,
      workspace,
      verificationWorkspace: workspace,
      tools: workspace.tools(),
    }
    store.ensureSession('s', 'scope')
    const run = store.start('s', '验收文件')
    const conditions = [
      contains('pass', 'actual.txt', 'actual evidence'),
      contains('fail', 'actual.txt', 'fiction'),
      exists('missing', 'missing.txt'),
      exists('secret', '.env'),
      exists('link', 'link.txt'),
    ]
    store.declareVerification(run.id, conditions)
    const first = await verifyConditions(store, run, env)
    expect(first.status).toBe('partial')
    expect(first.items.map((i) => i.status)).toEqual([
      'passed',
      'failed',
      'failed',
      'blocked',
      'blocked',
    ])
    expect(JSON.stringify(first.items.map((i) => i.evidence))).not.toContain('private')
    for (const decision of ['deny', 'ask'] as const) {
      expect(
        (
          await evaluateCondition(
            store,
            run,
            {
              ...env,
              policy: { paths: [{ pattern: 'actual.txt', decision }] },
            },
            conditions[0]
          )
        ).status
      ).toBe('blocked')
    }
    expect((await evaluateCondition(store, run, env, conditions[0], [])).status).toBe('blocked')
    expect(() =>
      store.declareVerification(run.id, [{ ...conditions[0], text: 'different' }])
    ).toThrow()
    store.pause(run)
    store.close()
    store = new AppStore(db)
    expect(store.verification(run.id)).toEqual(first)
    expect(() => store.declareVerification(run.id, [exists('new', 'actual.txt')])).toThrow()
    store.ensureSession('other', 'scope')
    const other = store.start('other', '独立任务')
    expect(store.verification(other.id).status).toBe('unconfigured')
    expect(() => store.beginVerification(other.id, 'pass')).toThrow()
  } finally {
    store.close()
    await rm(dir, { recursive: true, force: true })
  }
})

it('真实经批准工作区修改才有变更证据，外部编辑和模型声明不能冒充', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-verify-change-'))
  const store = new AppStore()
  try {
    await writeFile(join(dir, 'a.txt'), 'before')
    const workspace = await Workspace.open(dir, 'edit')
    const env = {
      ...emptyEnv,
      workspace,
      verificationWorkspace: workspace,
      tools: workspace.tools(),
    }
    store.ensureSession('s', 'scope')
    const run = store.start('s', '修改 a.txt 文件')
    const old = await workspace.read('a.txt')
    const change = { path: 'a.txt', expectedSha: old.sha256, oldText: 'before', newText: 'after' }
    const condition = (sha256: string): VerificationCondition => ({
      id: 'change',
      title: '实际变更',
      kind: 'file_changed',
      path: 'a.txt',
      sha256,
    })
    expect((await evaluateCondition(store, run, env, condition(old.sha256))).status).toBe('failed')
    expect(
      (await streamChat(store, run, model('replace_text', change), env, 64000, () => {})).status
    ).toBe('awaiting')
    expect(await readFile(join(dir, 'a.txt'), 'utf8')).toBe('before')
    store.decide('s', store.pending(run.id)[0].id, true)
    expect((await streamChat(store, store.claim('s'), model(), env, 64000, () => {})).status).toBe(
      'completed'
    )
    expect(
      store.events('s', run.id).find((e) => e.type === 'run.delivery_checked')?.data
    ).toMatchObject({ category: 'code', outcome: 'verified', kind: 'workspace' })
    const after = await workspace.read('a.txt')
    expect(after.text).toBe('after')
    expect((await evaluateCondition(store, run, env, condition(after.sha256))).status).toBe(
      'passed'
    )
    await writeFile(join(dir, 'a.txt'), 'unrelated external edit')
    expect(
      (await evaluateCondition(store, run, env, condition((await workspace.read('a.txt')).sha256)))
        .status
    ).toBe('failed')
    const next = store.start('s', '新一轮')
    expect((await evaluateCondition(store, next, env, condition(after.sha256))).status).toBe(
      'failed'
    )
    store.ensureSession('wrong', 'scope')
    const wrong = store.start('wrong', '修改 b.txt 文件')
    const current = await workspace.read('a.txt')
    const wrongChange = {
      path: 'a.txt',
      expectedSha: current.sha256,
      oldText: current.text,
      newText: 'wrong target edited',
    }
    expect(
      (await streamChat(store, wrong, model('replace_text', wrongChange), env, 64000, () => {}))
        .status
    ).toBe('awaiting')
    store.decide('wrong', store.pending(wrong.id)[0].id, true)
    expect(
      (await streamChat(store, store.claim('wrong'), model(), env, 64000, () => {})).status
    ).toBe('paused')
    expect(await readFile(join(dir, 'a.txt'), 'utf8')).toBe('wrong target edited')
    expect(
      store.events('wrong', wrong.id).find((e) => e.type === 'run.delivery_checked')?.data
    ).toMatchObject({ category: 'code', outcome: 'missing' })
    expect(store.events('wrong', wrong.id).some((e) => e.type === 'run.completion_repair')).toBe(
      false
    )
  } finally {
    store.close()
    await rm(dir, { recursive: true, force: true })
  }
})

it('真实 Node 测试命令退出非零时模型声称通过不能完成任务，拒绝或跨 Run 没有证据', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-verify-command-'))
  const store = new AppStore()
  try {
    await writeFile(
      join(dir, 'fixture.test.mjs'),
      "import {test} from 'node:test';import assert from 'node:assert/strict';test('fixture',()=>assert.equal(1,2));"
    )
    const workspace = await Workspace.open(
      dir,
      'edit',
      { test: [process.execPath, '--test', 'fixture.test.mjs'] },
      {},
      'trusted'
    )
    const env = {
      ...emptyEnv,
      workspace,
      verificationWorkspace: workspace,
      tools: workspace.tools(),
    }
    const condition: VerificationCondition = {
      id: 'tests',
      title: '项目测试',
      kind: 'test_passed',
      name: 'test',
    }
    store.ensureSession('s', 'scope')
    const run = store.start('s', '执行项目测试')
    store.declareVerification(run.id, [condition])
    expect((await evaluateCondition(store, run, env, condition)).status).toBe('blocked')
    expect(
      (
        await streamChat(
          store,
          run,
          model('project_command', { name: 'test' }),
          env,
          64000,
          () => {}
        )
      ).status
    ).toBe('awaiting')
    expect((await evaluateCondition(store, run, env, condition)).status).toBe('blocked')
    store.decide('s', store.pending(run.id)[0].id, true)
    expect((await streamChat(store, store.claim('s'), model(), env, 64000, () => {})).status).toBe(
      'paused'
    )
    expect(store.verification(run.id)).toMatchObject({
      status: 'failed',
      items: [{ status: 'failed', evidence: expect.stringContaining('退出码 1') }],
    })
    expect(store.events('s', run.id).filter((e) => e.type === 'tool.completed')).toHaveLength(1)
    store.ensureSession('other', 'scope')
    const other = store.start('other', '复用旧输出')
    expect((await evaluateCondition(store, other, env, condition)).status).toBe('blocked')
    expect(
      (
        await streamChat(
          store,
          other,
          model('project_command', { name: 'test' }),
          env,
          64000,
          () => {}
        )
      ).status
    ).toBe('awaiting')
    store.decide('other', store.pending(other.id)[0].id, false)
    await streamChat(store, store.claim('other'), model(), env, 64000, () => {})
    expect((await evaluateCondition(store, other, env, condition)).status).toBe('blocked')
  } finally {
    store.close()
    await rm(dir, { recursive: true, force: true })
  }
}, 30_000)

it('产物验收读取真实 SQLite 版本及内容，拒绝假 JSON、越权、错误版本和最大尝试超限', async () => {
  const store = new AppStore()
  try {
    store.ensureSession('s', 'scope')
    const run = store.start('s', '产物验收')
    const actual = createArtifact(store, run, { name: 'actual.json', content: '{"ok":true}' })
    const bad = createArtifact(store, run, { name: 'bad.json', content: 'invalid json' })
    const condition: VerificationCondition = {
      id: 'artifact',
      title: '真实 JSON',
      kind: 'artifact',
      artifactId: actual.id,
      version: 1,
      format: 'json',
      text: '"ok":true',
    }
    store.declareVerification(run.id, [condition])
    expect((await verifyConditions(store, run, emptyEnv)).status).toBe('passed')
    expect(
      (await evaluateCondition(store, run, emptyEnv, { ...condition, artifactId: bad.id })).status
    ).toBe('failed')
    expect(
      (await evaluateCondition(store, run, emptyEnv, { ...condition, version: 2 })).status
    ).toBe('failed')
    expect(
      (
        await evaluateCondition(
          store,
          run,
          { ...emptyEnv, policy: { tools: { artifact_read: 'deny' } } },
          condition
        )
      ).status
    ).toBe('blocked')
    store.ensureSession('other', 'scope')
    const other = store.start('other', '其他会话')
    expect((await evaluateCondition(store, other, emptyEnv, condition)).status).not.toBe('passed')
    for (let i = 0; i < 8; i++) await verifyConditions(store, run, emptyEnv)
    expect(store.verification(run.id).items[0]).toMatchObject({ attempts: 3, status: 'blocked' })
    expect(
      (await verifyConditions(store, run, emptyEnv, undefined, undefined, undefined, true)).status
    ).toBe('passed')
    expect(store.verification(run.id).items[0]).toMatchObject({ attempts: 4, status: 'passed' })
    await verifyConditions(store, run, emptyEnv, undefined, undefined, undefined, true)
    expect(store.verification(run.id).items[0]).toMatchObject({ attempts: 4, status: 'blocked' })
  } finally {
    store.close()
  }
})

it('跳过只能明确保留未验收状态，最终复查不把它变成通过', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-skip-'))
  const store = new AppStore()
  try {
    await writeFile(join(dir, 'a.txt'), 'verified')
    const workspace = await Workspace.open(dir, 'edit')
    const env = { ...emptyEnv, verificationWorkspace: workspace, tools: workspace.tools() }
    store.ensureSession('skip', 'scope')
    const run = store.start('skip', '客观验收')
    store.declareVerification(run.id, [exists('a', 'a.txt')])
    store.skipVerification(run.id, 'a')
    expect(
      (await verifyConditions(store, run, env, undefined, undefined, undefined, true)).items[0]
        .status
    ).toBe('skipped')
    expect(() => store.complete(run, run.messages)).toThrow('任务验收未通过')
    expect((await verifyConditions(store, run, env)).status).toBe('passed')
  } finally {
    store.close()
    await rm(dir, { recursive: true, force: true })
  }
})
