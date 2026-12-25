import { it, expect } from 'vitest'
import { mkdtemp, rm, writeFile, readFile, symlink, link, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { Workspace, workspaceConfig } from '@agent-workbench/core/workspace/index'
import { openEnvironment } from '@agent-workbench/core/agent/environment'
import { streamChat } from '@agent-workbench/core/agent/chat'
import { AppStore } from '@agent-workbench/core/storage/index'
import { permission } from '@agent-workbench/core/policy/index'
import { MockLanguageModelV4 } from 'ai/test'
import { simulateReadableStream } from 'ai'
const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 2, text: 2, reasoning: 0 },
}
type Stream = Awaited<ReturnType<MockLanguageModelV4['doStream']>>
function call(id: string, name: string, input: unknown): Stream {
  return {
    stream: simulateReadableStream({
      chunks: [
        { type: 'tool-call', toolCallId: id, toolName: name, input: JSON.stringify(input) },
        { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage },
      ],
    }),
  }
}
function answer(): Stream {
  return {
    stream: simulateReadableStream({
      chunks: [
        { type: 'text-start', id: 't' },
        { type: 'text-delta', id: 't', delta: '执行完成' },
        { type: 'text-end', id: 't' },
        { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage },
      ],
    }),
  }
}
it('实际临时 Git 项目：安全读取、精确修改及真实 Node 测试均经过运行时批准', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-project-'))
  const store = new AppStore()
  let env: Awaited<ReturnType<typeof openEnvironment>> | undefined
  try {
    await writeFile(join(dir, 'math.mjs'), 'export const value=1\n')
    await writeFile(
      join(dir, 'math.test.mjs'),
      "import {test} from 'node:test';import assert from 'node:assert/strict';import {value} from './math.mjs';test('value',()=>assert.equal(value,2));\n"
    )
    execFileSync('git', ['init', '-q'], { cwd: dir })
    execFileSync('git', ['add', '.'], { cwd: dir })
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
      { cwd: dir }
    )
    const workspace = await Workspace.open(dir, 'edit')
    const sha = (await workspace.read('math.mjs')).sha256
    env = await openEnvironment({
      AGENT_WORKSPACE: dir,
      AGENT_WORKSPACE_MODE: 'edit',
      AGENT_TRUST_WORKSPACE_COMMANDS: '1',
      AGENT_COMMAND_ISOLATION: 'trusted',
      AGENT_WORKSPACE_COMMANDS: JSON.stringify({
        test: [process.execPath, '--test', 'math.test.mjs'],
      }),
    })
    expect(permission('read_file', env.tools, env.policy)).toBe('allow')
    expect(permission('replace_text', env.tools, { tools: { replace_text: 'allow' } })).toBe('ask')
    expect(permission('project_command', env.tools, { tools: { project_command: 'allow' } })).toBe(
      'ask'
    )
    store.ensureSession('s', 'scope')
    let run = store.start('s', '修复代码并测试')
    let stage = 0
    const model = new MockLanguageModelV4({
      doStream: async (opts) => {
        if (++stage === 1) return call('read-1', 'read_file', { path: 'math.mjs' })
        expect(JSON.stringify(opts.prompt)).toContain(sha)
        return call('edit-1', 'replace_text', {
          path: 'math.mjs',
          expectedSha: sha,
          oldText: 'value=1',
          newText: 'value=2',
        })
      },
    })
    expect((await streamChat(store, run, model, env, 64000, () => {})).status).toBe('awaiting')
    expect(await readFile(join(dir, 'math.mjs'), 'utf8')).toContain('value=1')
    store.decide('s', store.pending(run.id)[0].id, true)
    run = store.claim('s')
    expect(
      (
        await streamChat(
          store,
          run,
          new MockLanguageModelV4({
            doStream: async () => call('test-1', 'project_command', { name: 'test' }),
          }),
          env,
          64000,
          () => {}
        )
      ).status
    ).toBe('awaiting')
    expect(await readFile(join(dir, 'math.mjs'), 'utf8')).toContain('value=2')
    store.decide('s', store.pending(run.id)[0].id, true)
    run = store.claim('s')
    expect(
      (
        await streamChat(
          store,
          run,
          new MockLanguageModelV4({
            doStream: async (opts) => {
              expect(JSON.stringify(opts.prompt)).toContain('pass 1')
              return answer()
            },
          }),
          env,
          64000,
          () => {}
        )
      ).status
    ).toBe('completed')
    expect((await workspace.gitDiff('math.mjs')).stdout).toContain('+export const value=2')
    expect((await workspace.gitStatus()).stdout).toContain('math.mjs')
    expect(store.events('s', run.id).filter((e) => e.type === 'tool.completed')).toHaveLength(2)
  } finally {
    store.close()
    await env?.close()
    await rm(dir, { recursive: true, force: true })
  }
}, 30_000)
it('路径边界、链接、敏感内容、旧指纹、精确替换与新文件均默认拒绝危险操作', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aw-boundary-')),
    dir = join(root, 'project')
  try {
    await mkdir(dir)
    await writeFile(join(root, 'outside.txt'), 'outside')
    await writeFile(join(dir, 'file.txt'), 'value=$x\n')
    await writeFile(join(dir, '.env'), 'secret=hidden')
    await symlink(join(root, 'outside.txt'), join(dir, 'link.txt'))
    await link(join(root, 'outside.txt'), join(dir, 'hard.txt'))
    await writeFile(join(dir, 'sensitive.txt'), 'api_key="really-private-token"')
    const ws = await Workspace.open(dir, 'edit')
    for (const path of [
      '../outside.txt',
      '/etc/passwd',
      '.env',
      'link.txt',
      'hard.txt',
      'sensitive.txt',
    ])
      await expect(ws.read(path)).rejects.toThrow()
    const before = await ws.read('file.txt')
    await expect(ws.replace('file.txt', '0'.repeat(64), 'value', 'new')).rejects.toThrow('已更改')
    await expect(ws.replace('file.txt', before.sha256, 'absent', 'new')).rejects.toThrow('唯一匹配')
    await ws.replace('file.txt', before.sha256, 'value', '$&literal')
    expect((await ws.read('file.txt')).text).toContain('$&literal')
    await ws.create('new.txt', 'hello')
    await expect(ws.create('new.txt', 'changed')).rejects.toThrow()
    const readonly = await Workspace.open(dir, 'read-only')
    expect(readonly.tools().replace_text).toBeUndefined()
    await expect(readonly.create('no.txt', 'bad')).rejects.toThrow('仅允许读取')
    expect(() =>
      workspaceConfig({
        AGENT_WORKSPACE: dir,
        AGENT_WORKSPACE_MODE: 'edit',
        AGENT_WORKSPACE_COMMANDS: '{"test":["node","--test"]}',
      })
    ).toThrow('信任')
    await expect(ws.command('unconfigured')).rejects.toThrow('明确配置')
    expect((await ws.list()).entries.map((e) => e.path)).not.toContain('.env')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
it('Plan/Research 工作区只能读取，命令取消不伪造成功', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-plan-'))
  try {
    const env = await openEnvironment({
      AGENT_WORKSPACE: dir,
      AGENT_WORKSPACE_MODE: 'edit',
      AGENT_PRESET: 'planning',
    })
    try {
      expect(env.tools.read_file).toBeDefined()
      expect(env.tools.replace_text).toBeUndefined()
      expect(env.tools.project_command).toBeUndefined()
    } finally {
      await env.close()
    }
    const ws = await Workspace.open(
      dir,
      'edit',
      { wait: [process.execPath, '-e', 'setTimeout(()=>{},30000)'] },
      {},
      'trusted'
    )
    const controller = new AbortController(),
      timer = setTimeout(() => controller.abort(), 100)
    try {
      await expect(ws.command('wait', controller.signal)).rejects.toThrow('核实')
    } finally {
      clearTimeout(timer)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
