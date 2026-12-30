import { expect, it, vi } from 'vitest'
import { mkdtemp, rm, mkdir, writeFile, readFile, rename, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { Workspace } from '@agent-workbench/core/workspace/index'
import { openEnvironment } from '@agent-workbench/core/agent/environment'
import { AppStore } from '@agent-workbench/core/storage/index'
import { streamChat } from '@agent-workbench/core/agent/chat'
import { gitReview } from '@agent-workbench/core/storage/git'
import { MockLanguageModelV4 } from 'ai/test'
import { simulateReadableStream } from 'ai'

const git = (root: string, ...args: string[]) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8' })
const commit = (root: string) =>
  git(
    root,
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    'commit',
    '-qm',
    'fixture'
  )
const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 2, text: 2, reasoning: 0 },
}
function call(path: string, sha: string, oldText: string, newText: string) {
  return new MockLanguageModelV4({
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [
          {
            type: 'tool-call',
            toolCallId: 'edit-' + path,
            toolName: 'replace_text',
            input: JSON.stringify({ path, expectedSha: sha, oldText, newText }),
          },
          { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage },
        ],
      }),
    }),
  })
}
function answer(before?: () => Promise<void>) {
  return new MockLanguageModelV4({
    doStream: async () => {
      await before?.()
      return {
        stream: simulateReadableStream({
          chunks: [
            { type: 'text-start', id: 't' },
            { type: 'text-delta', id: 't', delta: '完成' },
            { type: 'text-end', id: 't' },
            { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage },
          ],
        }),
      }
    },
  })
}

it('真实仓库状态、暂存/工作区差异、删除、重命名、未跟踪、日志/分支/精确历史，Git 读取不写入索引', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aw-git-'))
  try {
    git(root, 'init', '-q')
    for (const [path, text] of Object.entries({
      'tracked.txt': 'base\n',
      'removed.txt': 'remove\n',
      'rename old.txt': 'rename content\n',
      'literal*.txt': 'literal base\n',
      'literal-secret.txt': 'secret neighbour\n',
    }))
      await writeFile(join(root, path), text)
    git(root, 'add', '.')
    commit(root)
    const head = git(root, 'rev-parse', 'HEAD').trim()
    await writeFile(join(root, 'tracked.txt'), 'staged\n')
    git(root, 'add', 'tracked.txt')
    await writeFile(join(root, 'tracked.txt'), 'working\n')
    await rm(join(root, 'removed.txt'))
    await rename(join(root, 'rename old.txt'), join(root, 'rename new.txt'))
    git(root, 'add', '--', 'rename old.txt', 'rename new.txt')
    await mkdir(join(root, 'new'))
    await writeFile(join(root, 'new', 'untracked.txt'), 'new content\n')
    await writeFile(join(root, 'literal*.txt'), 'literal changed\n')
    await writeFile(join(root, 'literal-secret.txt'), 'hidden literal neighbour change\n')
    const index = await readFile(join(root, '.git/index'))
    const ws = await Workspace.open(root, 'read-only')
    const status = await ws.gitService.status()
    expect(status.head).toBe(head)
    expect(status.files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'tracked.txt', index: 'M', worktree: 'M' }),
        expect.objectContaining({ path: 'removed.txt', index: '.', worktree: 'D' }),
        expect.objectContaining({ path: 'rename new.txt', oldPath: 'rename old.txt', index: 'R' }),
        expect.objectContaining({ path: 'new/untracked.txt', index: '?', worktree: '?' }),
      ])
    )
    expect(JSON.stringify(status)).not.toContain('literal-secret')
    const staged = await ws.gitService.diff('tracked.txt', 'staged')
    expect(staged.diff).toContain('+staged')
    expect(staged.diff).not.toContain('+working')
    expect((await ws.gitService.diff('tracked.txt', 'worktree')).diff).toContain('+working')
    expect((await ws.gitService.diff('removed.txt')).diff).toContain('+++ /dev/null')
    expect((await ws.gitService.diff('new/untracked.txt')).diff).toContain('--- /dev/null')
    const literal = await ws.gitService.diff('literal*.txt')
    expect(literal.diff).toContain('+literal changed')
    expect(literal.diff).not.toContain('hidden literal neighbour')
    expect(await ws.gitService.log()).toEqual([{ commit: head, created: expect.any(Number) }])
    expect(await ws.gitService.branches()).toEqual([expect.objectContaining({ commit: head })])
    expect(await ws.gitService.show(head, 'tracked.txt')).toMatchObject({
      commit: head,
      content: 'base\n',
    })
    await expect(ws.gitService.show('HEAD', 'tracked.txt')).rejects.toThrow()
    await expect(ws.gitService.show(head, 'literal-secret.txt')).rejects.toThrow()
    expect(await readFile(join(root, '.git/index'))).toEqual(index)
    expect(git(root, 'rev-parse', 'HEAD').trim()).toBe(head)
    expect(await readFile(join(root, 'tracked.txt'), 'utf8')).toBe('working\n')
    const scoped = await Workspace.open(
      root,
      'read-only',
      {},
      { paths: [{ pattern: 'literal-secret.txt', decision: 'deny' }] }
    )
    await expect(scoped.gitService.status()).rejects.toThrow('禁止扫描')
    expect((await scoped.gitService.diff('literal*.txt')).diff).toContain('+literal changed')
    await expect(scoped.gitService.diff('literal-secret.txt')).rejects.toThrow()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('真实 Git 不执行恶意 clean/filter/include helper；链接、二进制、敏感历史以及权限拒绝', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aw-git-safe-'))
  try {
    git(root, 'init', '-q')
    await writeFile(join(root, 'file.txt'), 'clean\n')
    await writeFile(join(root, 'credential-body.txt'), 'secret path\n')
    await writeFile(join(root, 'content.txt'), 'api_key="really-private-token"\n')
    await writeFile(join(root, 'binary.txt'), Buffer.from([0, 1, 2]))
    git(root, 'add', '.')
    commit(root)
    const head = git(root, 'rev-parse', 'HEAD').trim()
    const ws = await Workspace.open(root, 'read-only')
    await expect(ws.gitService.show(head, 'content.txt')).rejects.toThrow()
    await expect(ws.gitService.show(head, 'binary.txt')).rejects.toThrow()
    await expect(ws.gitService.show(head, 'credential-body.txt')).rejects.toThrow()
    const readDenied = await Workspace.open(root, 'read-only', {}, { tools: { read_file: 'deny' } })
    await expect(readDenied.gitService.show(head, 'file.txt')).rejects.toThrow()
    await expect(readDenied.gitService.diff('file.txt')).rejects.toThrow()
    await writeFile(join(root, '.gitattributes'), 'file.txt filter=evil\n')
    // 使用固定本地 fixture，若 Git 调用 clean，会写 marker（不得发生）。
    const marker = join(root, 'helper-ran')
    git(
      root,
      'config',
      'filter.evil.clean',
      `"${process.execPath}" -e "require('node:fs').writeFileSync('${marker}','bad');process.stdin.pipe(process.stdout)"`
    )
    await writeFile(join(root, 'file.txt'), 'modified\n')
    await expect(ws.gitService.status()).rejects.toThrow('未核实')
    await expect(ws.gitService.diff('file.txt')).rejects.toThrow('未核实')
    await expect(readFile(marker)).rejects.toThrow()
    git(root, 'config', '--remove-section', 'filter.evil')
    git(root, 'config', 'include.path', join(root, 'not-a-config'))
    await expect(ws.gitService.status()).rejects.toThrow('未核实')
    git(root, 'config', '--unset', 'include.path')
    await symlink(join(root, 'file.txt'), join(root, '.git/objects', 'linked'))
    await expect(ws.gitService.status()).rejects.toThrow('链接')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('新建无 HEAD 仓库，未跟踪文件和新增差异可读', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aw-git-initial-'))
  try {
    git(root, 'init', '-q')
    await writeFile(join(root, 'new.txt'), 'new\n')
    const ws = await Workspace.open(root, 'read-only')
    expect(await ws.gitService.status()).toMatchObject({
      head: null,
      files: [{ path: 'new.txt', index: '?', worktree: '?' }],
    })
    expect((await ws.gitService.diff('new.txt')).diff).toContain('+new')
    expect(await ws.gitService.log()).toEqual([])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('实际 SDK 人工审批、原始基线跨恢复不覆盖、真实 Agent 变更及同文件并发修改，SQLite 重开仍可审查', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aw-git-run-'))
  const dbroot = await mkdtemp(join(tmpdir(), 'aw-git-db-'))
  const db = join(dbroot, 'state.sqlite')
  const store = new AppStore(db)
  let env: Awaited<ReturnType<typeof openEnvironment>> | undefined
  let runId: string
  let secondId: string
  try {
    git(root, 'init', '-q')
    for (const path of ['agent.txt', 'mixed.txt', 'preexisting.txt'])
      await writeFile(join(root, path), 'original\n')
    git(root, 'add', '.')
    commit(root)
    await writeFile(join(root, 'preexisting.txt'), 'user original change\n')
    env = await openEnvironment({ AGENT_WORKSPACE: root, AGENT_WORKSPACE_MODE: 'edit' })
    const ws = env.verificationWorkspace!
    store.ensureSession('s', 'scope')
    let run = store.start('s', '实际工作区修改')
    runId = run.id
    const sha = (await ws.read('agent.txt')).sha256
    expect(
      (
        await streamChat(
          store,
          run,
          call('agent.txt', sha, 'original', 'agent change'),
          env,
          64000,
          () => {}
        )
      ).status
    ).toBe('awaiting')
    const awaiting = gitReview(store, 's', run.id).review!
    expect(awaiting.baseline.files.map((row) => row.path)).toEqual(['preexisting.txt'])
    expect(awaiting.latest?.files.some((row) => row.path === 'agent.txt')).toBe(false)
    expect(await readFile(join(root, 'agent.txt'), 'utf8')).toBe('original\n')
    store.decide('s', store.pending(run.id)[0].id, true)
    run = store.claim('s')
    expect((await streamChat(store, run, answer(), env, 64000, () => {})).status).toBe('completed')
    const final = gitReview(store, 's', run.id).review!
    expect(final.baseline).toEqual(awaiting.baseline)
    expect(final.latest?.files.find((row) => row.path === 'agent.txt')).toMatchObject({
      origin: 'native',
      unstaged: { diff: expect.stringContaining('+agent change') },
    })
    expect(final.latest?.files.find((row) => row.path === 'preexisting.txt')).toMatchObject({
      origin: 'preexisting',
    })
    run = store.start('s', '并发文件修改')
    secondId = run.id
    expect(
      (
        await streamChat(
          store,
          run,
          call('mixed.txt', (await ws.read('mixed.txt')).sha256, 'original', 'agent mixed'),
          env,
          64000,
          () => {}
        )
      ).status
    ).toBe('awaiting')
    store.decide('s', store.pending(run.id)[0].id, true)
    run = store.claim('s')
    expect(
      (
        await streamChat(
          store,
          run,
          answer(async () => {
            expect(await readFile(join(root, 'mixed.txt'), 'utf8')).toBe('agent mixed\n')
            await writeFile(join(root, 'mixed.txt'), 'external concurrent change\n')
            await writeFile(join(root, 'new-during-run.txt'), 'unknown author\n')
          }),
          env,
          64000,
          () => {}
        )
      ).status
    ).toBe('completed')
    const mixed = gitReview(store, 's', run.id).review!
    expect(mixed.latest?.files.find((row) => row.path === 'mixed.txt')).toMatchObject({
      origin: 'mixed',
      unstaged: { diff: expect.stringContaining('+external concurrent change') },
    })
    expect(mixed.latest?.files.find((row) => row.path === 'new-during-run.txt')).toMatchObject({
      origin: 'unattributed',
    })
    store.ensureSession('other', 'scope')
    expect(gitReview(store, 'other', runId).review).toBeUndefined()
    await env.close()
    env = undefined
    store.close()
    const reopened = new AppStore(db)
    try {
      expect(gitReview(reopened, 's', runId).review).toEqual(final)
      expect(gitReview(reopened, 's', secondId).review).toEqual(mixed)
    } finally {
      reopened.close()
    }
  } finally {
    await env?.close()
    try {
      store.close()
    } catch {
      /* already closed */
    }
    await rm(root, { recursive: true, force: true })
    await rm(dbroot, { recursive: true, force: true })
  }
}, 30000)

it('恢复缺少首次基线的 Run 禁止补造前置状态', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aw-git-resume-'))
  const store = new AppStore()
  try {
    git(root, 'init', '-q')
    await writeFile(join(root, 'later.txt'), 'already modified\n')
    const env = await openEnvironment({ AGENT_WORKSPACE: root, AGENT_WORKSPACE_MODE: 'edit' })
    try {
      store.ensureSession('s', 'scope')
      const run = store.start('s', '恢复旧任务')
      // 模拟首次尝试已经发生但未写入 Git 基线。
      store.attempt(run)
      store.pause(run)
      const resumed = store.claim('s')
      expect((await streamChat(store, resumed, answer(), env, 64000, () => {})).status).toBe(
        'completed'
      )
      const review = gitReview(store, 's', run.id).review!
      expect(review.baseline.state).toBe('unavailable')
      expect(review.baseline.files).toEqual([])
      expect(review.latest?.files.find((row) => row.path === 'later.txt')?.origin).toBe(
        'unattributed'
      )
    } finally {
      await env.close()
    }
  } finally {
    store.close()
    await rm(root, { recursive: true, force: true })
  }
})

it('Git 直接读取 ask/deny 不被自动基线或运行时绕过', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aw-git-policy-'))
  const store = new AppStore()
  try {
    git(root, 'init', '-q')
    await writeFile(join(root, 'test.txt'), 'visible\n')
    const env = await openEnvironment({
      AGENT_WORKSPACE: root,
      AGENT_WORKSPACE_MODE: 'edit',
      AGENT_PERMISSIONS: JSON.stringify({ tools: { git_diff: 'ask', git_status: 'deny' } }),
    })
    try {
      store.ensureSession('s', 'scope')
      const run = store.start('s', '不能自动扫描')
      expect((await streamChat(store, run, answer(), env, 64000, () => {})).status).toBe(
        'completed'
      )
      expect(gitReview(store, 's', run.id).review).toBeUndefined()
      await expect(env.harness.workspaceBrowser!.git()).rejects.toThrow('权限')
    } finally {
      await env.close()
    }
  } finally {
    store.close()
    await rm(root, { recursive: true, force: true })
  }
})

it.each(['complete', 'cancel'] as const)(
  '真实 Git 最终捕获等待边界与迟到快照：%s',
  async (mode) => {
    const root = await mkdtemp(join(tmpdir(), 'aw-git-settle-'))
    const store = new AppStore(':memory:')
    const entered = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>(),
      late = Promise.withResolvers<void>()
    const cancellation = new AbortController()
    let env: Awaited<ReturnType<typeof openEnvironment>> | undefined
    try {
      git(root, 'init', '-q')
      await writeFile(join(root, 'file.txt'), 'initial\n')
      git(root, 'add', '.')
      commit(root)
      env = await openEnvironment({ AGENT_WORKSPACE: root, AGENT_WORKSPACE_MODE: 'edit' })
      const service = env.verificationWorkspace!.gitService
      const capture = service.capture.bind(service)
      const spy = vi
        .spyOn(service, 'capture')
        .mockImplementation(async (signal, withDiff, extraPaths) => {
          // 真实 Git 读取，只有本轮首次最终捕获延迟返回；不伪造 Git 状态。
          const actual = await capture(signal, withDiff, extraPaths)
          if (withDiff && spy.mock.calls.filter((params) => params[1]).length === 1) {
            entered.resolve()
            await release.promise
            late.resolve()
          }
          return actual
        })
      store.ensureSession('settling', 'scope')
      const run = store.start('settling', '普通任务')
      const terminal: string[] = []
      const pending = streamChat(
        store,
        run,
        answer(async () => {
          await writeFile(join(root, 'file.txt'), 'first change\n')
        }),
        env,
        64000,
        (part) => {
          if (part.type === 'finish') terminal.push(store.listRuns('settling')[0].status)
        },
        cancellation.signal
      )
      await entered.promise
      expect(store.state('settling')).toMatchObject({
        status: 'running',
        activity: { phase: 'settling' },
      })
      expect(terminal).toEqual([])
      expect(gitReview(store, 'settling', run.id).review?.latest).toBeUndefined()
      if (mode === 'complete') {
        release.resolve()
        expect((await pending).status).toBe('completed')
        expect(terminal).toEqual(['completed'])
        expect(
          gitReview(store, 'settling', run.id).review?.latest?.files[0]?.unstaged?.diff
        ).toContain('+first change')
      } else {
        cancellation.abort()
        expect((await pending).status).toBe('paused')
        expect(terminal).toEqual([])
        const first = gitReview(store, 'settling', run.id).review!
        expect(first.status).toBe('paused')
        expect(first.latest?.state).toBe('unavailable')
        const resumed = store.claim('settling')
        expect(resumed.id).toBe(run.id)
        expect(
          (
            await streamChat(
              store,
              resumed,
              answer(async () => {
                await writeFile(join(root, 'file.txt'), 'new attempt\n')
              }),
              env,
              64000,
              () => {}
            )
          ).status
        ).toBe('completed')
        const final = gitReview(store, 'settling', run.id).review!
        expect(final.baseline).toEqual(first.baseline)
        expect(final.latest?.files[0]?.unstaged?.diff).toContain('+new attempt')
        release.resolve()
        await late.promise
        await new Promise((resolve) => setImmediate(resolve))
        expect(gitReview(store, 'settling', run.id).review).toEqual(final)
        expect(
          store.events('settling', run.id).filter((event) => event.type === 'run.completed')
        ).toHaveLength(1)
      }
    } finally {
      release.resolve()
      await env?.close()
      store.close()
      await rm(root, { recursive: true, force: true })
    }
  },
  30000
)
