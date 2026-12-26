import { expect, it } from 'vitest'
import { mkdtemp, readFile, writeFile, symlink, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Workspace } from '@agent-workbench/core/workspace/index'
import { openEnvironment } from '@agent-workbench/core/agent/environment'
import { AppStore } from '@agent-workbench/core/storage/index'
import { streamChat } from '@agent-workbench/core/agent/chat'
import { MockLanguageModelV4 } from 'ai/test'
import { simulateReadableStream } from 'ai'
const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 2, text: 2, reasoning: 0 },
}
type StreamPart =
  Awaited<ReturnType<MockLanguageModelV4['doStream']>>['stream'] extends ReadableStream<infer T>
    ? T
    : never
const mock = (name?: string, input?: unknown) =>
  new MockLanguageModelV4({
    doStream: async () => ({
      stream: simulateReadableStream<StreamPart>({
        chunks: name
          ? [
              {
                type: 'tool-call',
                toolCallId: 'file-1',
                toolName: name,
                input: JSON.stringify(input),
              },
              { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool-calls' }, usage },
            ]
          : [
              { type: 'text-start', id: 't' },
              { type: 'text-delta', id: 't', delta: '完成' },
              { type: 'text-end', id: 't' },
              { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage },
            ],
      }),
    }),
  })
it('真实拟议 diff 与版本审批持久化，并在确认写入后才作为实际变更展示', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-diff-')),
    db = join(dir, 'store.sqlite')
  let store = new AppStore(db)
  const env = await openEnvironment({ AGENT_WORKSPACE: dir, AGENT_WORKSPACE_MODE: 'edit' })
  try {
    store.ensureSession('s', 'scope')
    store.ensureSession('other', 'scope')
    const run = store.start('s', '创建文件')
    expect(
      (
        await streamChat(
          store,
          run,
          mock('create_file', { path: 'a.txt', text: 'a\nb\n' }),
          env,
          64000,
          () => {}
        )
      ).status
    ).toBe('awaiting')
    expect(store.fileChanges('other')).toEqual([])
    const pending = store.pending(run.id)[0]
    expect(pending.fileChange).toMatchObject({
      status: 'proposed',
      proposal: {
        path: 'a.txt',
        operation: 'create',
        added: 2,
        removed: 0,
        diff: expect.stringContaining('+a\n+b\n'),
      },
    })
    await expect(readFile(join(dir, 'a.txt'), 'utf8')).rejects.toThrow()
    store.close()
    store = new AppStore(db)
    store.decide('s', pending.id, true)
    expect(store.fileChanges('s')[0].status).toBe('approved')
    expect((await streamChat(store, store.claim('s'), mock(), env, 64000, () => {})).status).toBe(
      'completed'
    )
    expect(await readFile(join(dir, 'a.txt'), 'utf8')).toBe('a\nb\n')
    expect(store.fileChanges('s')[0].status).toBe('applied')
    expect(store.fileChanges('s')[0].proposal).toEqual(pending.fileChange?.proposal)
    store.close()
    store = new AppStore(db)
    expect(store.fileChanges('s')[0].status).toBe('applied')
  } finally {
    store.close()
    await env.close()
    await rm(dir, { recursive: true, force: true })
  }
})
it('旧版本批准不可复用，外部改动和之后恢复原内容均不能盲写；拒绝和无变化不冒充成功变更', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-stale-'))
  const store = new AppStore()
  const env = await openEnvironment({ AGENT_WORKSPACE: dir, AGENT_WORKSPACE_MODE: 'edit' })
  const ws = await Workspace.open(dir, 'edit')
  try {
    await writeFile(join(dir, 'a.txt'), 'original\n')
    const sha = (await ws.read('a.txt')).sha256
    store.ensureSession('s', 'scope')
    const run = store.start('s', '修改')
    const input = { path: 'a.txt', expectedSha: sha, oldText: 'original', newText: 'edited' }
    expect(
      (await streamChat(store, run, mock('replace_text', input), env, 64000, () => {})).status
    ).toBe('awaiting')
    const proposal = store.fileChanges('s')[0].proposal
    expect(proposal).toMatchObject({
      added: 1,
      removed: 1,
      diff: expect.stringContaining('-original\n+edited'),
    })
    store.decide('s', store.pending(run.id)[0].id, true)
    await writeFile(join(dir, 'a.txt'), 'external\n')
    await streamChat(store, store.claim('s'), mock(), env, 64000, () => {})
    expect(store.fileChanges('s')[0].status).toBe('stale')
    expect(await readFile(join(dir, 'a.txt'), 'utf8')).toBe('external\n')
    await writeFile(join(dir, 'a.txt'), 'original\n')
    expect(
      store.verifyFileApproval(store.claim('s').id, 'file-1', 'replace_text', input, proposal!)
    ).toBe(false)
    expect(await readFile(join(dir, 'a.txt'), 'utf8')).toBe('original\n')
    // 独立会话未继承任何审批记录。
    store.ensureSession('r', 'scope')
    const rejected = store.start('r', '拒绝')
    await streamChat(store, rejected, mock('replace_text', input), env, 64000, () => {})
    store.decide('r', store.pending(rejected.id)[0].id, false)
    expect(store.fileChanges('r')[0].status).toBe('rejected')
    store.ensureSession('n', 'scope')
    const noop = store.start('n', '无变化')
    await streamChat(
      store,
      noop,
      mock('replace_text', { ...input, newText: 'original' }),
      env,
      64000,
      () => {}
    )
    store.decide('n', store.pending(noop.id)[0].id, true)
    await streamChat(store, store.claim('n'), mock(), env, 64000, () => {})
    expect(store.fileChanges('n')[0]).toMatchObject({
      status: 'no-change',
      proposal: { changed: false, added: 0, removed: 0 },
    })
  } finally {
    store.close()
    await env.close()
    await rm(dir, { recursive: true, force: true })
  }
})
it('路径越界、链接、敏感内容、超大文件不得生成可批准差异；安全超展示预算仅返元数据', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-diff-safe-'))
  const store = new AppStore()
  const env = await openEnvironment({ AGENT_WORKSPACE: dir, AGENT_WORKSPACE_MODE: 'edit' })
  try {
    const ws = await Workspace.open(dir, 'edit')
    for (const path of ['../escape.txt', '.env', '/etc/passwd'])
      await expect(ws.proposeChange('create', { path, text: 'safe' })).rejects.toThrow()
    await writeFile(join(dir, 'real.txt'), 'safe')
    await symlink(join(dir, 'real.txt'), join(dir, 'link.txt'))
    await expect(
      ws.proposeChange('replace', {
        path: 'link.txt',
        expectedSha: '0'.repeat(64),
        oldText: 'safe',
        newText: 'other',
      })
    ).rejects.toThrow()
    await writeFile(join(dir, 'big.txt'), 'x'.repeat(65 * 1024))
    await expect(
      ws.proposeChange('replace', {
        path: 'big.txt',
        expectedSha: '0'.repeat(64),
        oldText: 'x',
        newText: 'other',
      })
    ).rejects.toThrow()
    const large = await ws.proposeChange('create', {
      path: 'long.txt',
      text: 'x'.repeat(34 * 1024),
    })
    expect(large).toMatchObject({ added: 1, removed: 0, diff: null })
    store.ensureSession('s', 'scope')
    const run = store.start('s', '安全检查')
    await streamChat(
      store,
      run,
      mock('create_file', { path: 'bad.txt', text: 'api_key=VERY-SENSITIVE-KEY' }),
      env,
      64000,
      () => {}
    )
    const approval = store.pending(run.id)[0]
    expect(approval.input).toEqual({})
    expect(store.fileChanges('s')[0]).toMatchObject({ status: 'unavailable', proposal: null })
    expect(JSON.stringify(store.fileChanges('s'))).not.toContain('VERY-SENSITIVE-KEY')
    expect(() => store.decide('s', approval.id, true)).toThrow('不可验证')
    store.decide('s', approval.id, false)
    await expect(readFile(join(dir, 'bad.txt'), 'utf8')).rejects.toThrow()
  } finally {
    store.close()
    await env.close()
    await rm(dir, { recursive: true, force: true })
  }
})
it('写入已发生但执行结果丢失，账本为 unknown 且差异不得冒充已验证；放弃也不冒充成功', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-diff-uncertain-'))
  const store = new AppStore()
  const env = await openEnvironment({ AGENT_WORKSPACE: dir, AGENT_WORKSPACE_MODE: 'edit' })
  try {
    const native = env.tools.create_file
    const execute = native.execute!
    // 模拟真实写入成功后进程/执行链丢失结果，保障未知副作用分支。
    native.execute = async (input, options) => {
      await execute(input, options)
      throw Error('模拟写入后结果丢失')
    }
    store.ensureSession('s', 'scope')
    const run = store.start('s', '创建')
    expect(
      (
        await streamChat(
          store,
          run,
          mock('create_file', { path: 'lost.txt', text: 'written' }),
          env,
          64000,
          () => {}
        )
      ).status
    ).toBe('awaiting')
    store.decide('s', store.pending(run.id)[0].id, true)
    const resumed = await streamChat(store, store.claim('s'), mock(), env, 64000, () => {})
    expect(resumed.status).toBe('reconcile')
    expect(await readFile(join(dir, 'lost.txt'), 'utf8')).toBe('written')
    expect(store.fileChanges('s')[0].status).toBe('uncertain')
    expect(store.claim('s').status).toBe('reconcile')
    store.abandon('s')
    expect(store.fileChanges('s')[0].status).toBe('uncertain')
    store.ensureSession('abandon', 'scope')
    const abandoned = store.start('abandon', '新建')
    await streamChat(
      store,
      abandoned,
      mock('create_file', { path: 'never.txt', text: 'never' }),
      env,
      64000,
      () => {}
    )
    store.abandon('abandon')
    expect(store.fileChanges('abandon')[0].status).toBe('abandoned')
    await expect(readFile(join(dir, 'never.txt'), 'utf8')).rejects.toThrow()
  } finally {
    store.close()
    await env.close()
    await rm(dir, { recursive: true, force: true })
  }
})
