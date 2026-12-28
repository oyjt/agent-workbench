import { expect, it } from 'vitest'
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { MockLanguageModelV4 } from 'ai/test'
import { simulateReadableStream } from 'ai'
import { AppStore } from '@agent-workbench/core/storage/index'
import { Workspace } from '@agent-workbench/core/workspace/index'
import { streamChat, type Environment } from '@agent-workbench/core/agent/chat'
import {
  discoverProjectTests,
  reportedTestCounts,
} from '../packages/core/src/workspace/project-tests.ts'

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 2, text: 2, reasoning: 0 },
}
type Part =
  Awaited<ReturnType<MockLanguageModelV4['doStream']>>['stream'] extends ReadableStream<infer T>
    ? T
    : never
function model(name?: string) {
  return new MockLanguageModelV4({
    doStream: async () => ({
      stream: simulateReadableStream<Part>({
        chunks: name
          ? [
              {
                type: 'tool-call',
                toolCallId: 'cmd',
                toolName: 'project_command',
                input: JSON.stringify({ name }),
              },
              { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage },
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
}
const env = (ws: Workspace): Environment => ({
  tools: ws.tools(),
  workspace: ws,
  verificationWorkspace: ws,
  policy: ws.policy,
  close: async () => {},
})
function git(root: string) {
  execFileSync('git', ['init', '-q'], { cwd: root })
  execFileSync('git', ['add', '.'], { cwd: root })
  execFileSync(
    'git',
    [
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      'commit',
      '-qm',
      'fixture',
    ],
    { cwd: root }
  )
}

it('发现真实项目脚本，无脚本执行、安装或新增权限；准确关联固定 argv', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-test-discover-'))
  try {
    await writeFile(
      join(dir, 'package.json'),
      JSON.stringify({
        scripts: {
          test: "node -e \"require('fs').writeFileSync('marker','x')\"",
          posttest: 'arbitrary',
          typecheck: 'tsc --noEmit',
          install: 'arbitrary',
        },
        dependencies: { react: '*', vue: '*', nuxt: '*' },
        devDependencies: { typescript: '*' },
      })
    )
    const ws = await Workspace.open(
      dir,
      'edit',
      {
        test: ['npm', 'run', 'test'],
        check: ['pnpm', 'run', 'typecheck'],
        other: ['npm', 'run', 'test', '--extra'],
      },
      {},
      'trusted'
    )
    expect(await discoverProjectTests(ws)).toEqual({
      frameworks: ['Node.js', 'TypeScript', 'React', 'Vue', 'Nuxt'],
      scripts: ['test', 'typecheck'],
      commands: [
        { name: 'test', script: 'test' },
        { name: 'check', script: 'typecheck' },
        { name: 'other' },
      ],
    })
    await expect(readFile(join(dir, 'marker'))).rejects.toThrow()
    const denied = await Workspace.open(dir, 'read-only', {}, { tools: { read_file: 'deny' } })
    expect(await discoverProjectTests(denied)).toEqual({
      frameworks: [],
      scripts: [],
      commands: [],
    })
    expect(denied.tools().project_tests).toBeUndefined()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('实际批准 Node 测试、持久化退出码、TAP 汇总、前后 Git 快照，之后源文件变更阻止旧验收', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-test-run-')),
    db = join(await mkdtemp(join(tmpdir(), 'aw-test-db-')), 'db.sqlite')
  let store = new AppStore(db)
  try {
    await writeFile(
      join(dir, 'fixture.test.mjs'),
      "import {test} from 'node:test';import assert from 'node:assert/strict';test('fixture passes',()=>assert.equal(1,1));"
    )
    git(dir)
    const ws = await Workspace.open(
      dir,
      'edit',
      { test: [process.execPath, '--test', '--test-reporter=tap', 'fixture.test.mjs'] },
      {},
      'trusted'
    )
    store.ensureSession('s', 'scope')
    const run = store.start('s', '项目测试')
    store.declareVerification(run.id, [
      { id: 'tests', title: '真实测试', kind: 'test_passed', name: 'test' },
    ])
    expect((await streamChat(store, run, model('test'), env(ws), 64000, () => {})).status).toBe(
      'awaiting'
    )
    expect(store.listRuns('s')[0].projectTests?.[0]).toMatchObject({
      status: 'awaiting',
      exitCode: null,
    })
    store.decide('s', store.pending(run.id)[0].id, true)
    expect(
      (await streamChat(store, store.claim('s'), model(), env(ws), 64000, () => {})).status
    ).toBe('completed')
    expect(store.listRuns('s')[0].projectTests?.[0]).toMatchObject({
      status: 'passed',
      exitCode: 0,
      durationMs: expect.any(Number),
      stdout: expect.stringContaining('fixture passes'),
      reportedCounts: { tests: 1, passed: 1, failed: 0, skipped: 0, todo: 0 },
      git: { state: 'unchanged', before: expect.any(String), after: expect.any(String) },
    })
    const projection = store.listRuns('s')[0].projectTests
    store.close()
    store = new AppStore(db)
    expect(store.listRuns('s')[0].projectTests).toEqual(projection)
    // 属于已结束 Run 的历史证据，不允许直接覆写。原验收评估函数能识别当前源文件已改变。
    await writeFile(join(dir, 'fixture.test.mjs'), 'changed')
    const { evaluateCondition } = await import('../packages/core/src/agent/verification.ts')
    expect(
      (
        await evaluateCondition(store, run, env(ws), {
          id: 'tests',
          title: '真实测试',
          kind: 'test_passed',
          name: 'test',
        })
      ).status
    ).toBe('blocked')
  } finally {
    store.close()
    await rm(dir, { recursive: true, force: true })
    await rm(join(db, '..'), { recursive: true, force: true })
  }
}, 30000)

it('真实 tsc 错误与安全相对路径、输出超限；不伪造未知计数', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-test-diagnostic-'))
  try {
    await writeFile(join(dir, 'sample.ts'), 'const n: number = "not number";\n')
    const tsc = join(process.cwd(), 'node_modules', 'typescript', 'bin', 'tsc')
    const ws = await Workspace.open(
      dir,
      'edit',
      {
        typecheck: [process.execPath, tsc, '--noEmit', '--pretty', 'false', 'sample.ts'],
        noisy: [process.execPath, '-e', 'process.stdout.write("x".repeat(70000))'],
      },
      {},
      'trusted'
    )
    const result = await ws.command('typecheck')
    expect(result.exitCode).not.toBe(0)
    expect(result.projectTest.diagnostics).toContainEqual(
      expect.objectContaining({ path: 'sample.ts', line: 1, code: 'TS2322' })
    )
    const output = await ws.command('noisy')
    expect(output.truncated).toBe(true)
    expect(Buffer.byteLength(output.stdout)).toBeLessThanOrEqual(65536)
    expect(output.projectTest.reportedCounts).toBeUndefined()
    expect(
      reportedTestCounts(
        'TAP version 13\n# tests 2\n# pass 1\n# fail 0\n# skipped 0\n# todo 0',
        false
      )
    ).toBeUndefined()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}, 30000)

it('命令拒绝、未登记、启动失败、取消均不伪装成功或绕过审批', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-test-failure-'))
  const store = new AppStore()
  try {
    const ws = await Workspace.open(
      dir,
      'edit',
      {
        missing: ['/nonexistent-aw-test-executable'],
        wait: [process.execPath, '-e', 'setTimeout(()=>{},30000)'],
      },
      {},
      'trusted'
    )
    await expect(ws.command('unregistered')).rejects.toThrow()
    await expect(ws.command('wait', AbortSignal.timeout(100))).rejects.toThrow('核实')
    store.ensureSession('s', 'scope')
    const rejected = store.start('s', '拒绝')
    await streamChat(store, rejected, model('missing'), env(ws), 64000, () => {})
    store.decide('s', store.pending(rejected.id)[0].id, false)
    await streamChat(store, store.claim('s'), model(), env(ws), 64000, () => {})
    expect(store.listRuns('s')[0].projectTests?.[0]).toMatchObject({
      status: 'rejected',
      exitCode: null,
    })
    const run = store.start('s', '不存在的命令')
    await streamChat(store, run, model('missing'), env(ws), 64000, () => {})
    store.decide('s', store.pending(run.id)[0].id, true)
    expect(
      (await streamChat(store, store.claim('s'), model(), env(ws), 64000, () => {})).status
    ).toBe('reconcile')
    expect(store.listRuns('s')[0].projectTests?.[0]).toMatchObject({
      status: 'unknown',
      exitCode: null,
    })
    const denied = await Workspace.open(
      dir,
      'edit',
      { wait: [process.execPath, '-e', 'process.exit(0)'] },
      { commands: [{ pattern: 'wait', decision: 'deny' }] },
      'trusted'
    )
    await expect(denied.command('wait')).rejects.toThrow()
  } finally {
    store.close()
    await rm(dir, { recursive: true, force: true })
  }
})

it('实际跨 Workspace 实例共享四个命令槽位，满时拒绝且退出后释放', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-test-concurrency-'))
  try {
    const commands = {
      wait: [process.execPath, '-e', 'setTimeout(()=>console.log("finished"),200)'],
    }
    const first = await Workspace.open(dir, 'edit', commands, {}, 'trusted')
    const second = await Workspace.open(dir, 'edit', commands, {}, 'trusted')
    const active = [first, second, first, second].map((ws) => ws.command('wait'))
    try {
      await expect(second.command('wait')).rejects.toThrow('并发已满')
    } finally {
      await Promise.allSettled(active)
    }
    expect((await Promise.all(active)).map((result) => result.exitCode)).toEqual([0, 0, 0, 0])
    expect((await second.command('wait')).stdout).toContain('finished')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
