import { it, expect } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MockLanguageModelV4 } from 'ai/test'
import { simulateReadableStream, tool } from 'ai'
import { z } from 'zod'
import { ExtensionRegistry } from '@agent-workbench/core/extensions/index'
import { guardedTools } from '@agent-workbench/core/tools/effect-guard'
import { artifactTools } from '../packages/core/src/tools/artifacts.ts'
import { AppStore } from '@agent-workbench/core/storage/index'
import {
  createArtifact,
  readArtifact,
  updateArtifact,
  listArtifacts,
} from '@agent-workbench/core/storage/artifacts'
import { streamChat, type Environment } from '@agent-workbench/core/agent/chat'
import { artifactMaxBytes, artifactMaxFiles } from '@agent-workbench/protocol/artifacts'

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 2, text: 2, reasoning: 0 },
}
const env: Environment = { tools: {}, policy: {}, close: async () => {} }
function creating() {
  return new MockLanguageModelV4({
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [
          {
            type: 'tool-call',
            toolCallId: 'artifact-1',
            toolName: 'artifact_create',
            input: JSON.stringify({ name: '交付.md', content: '# 真实交付' }),
          },
          { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage },
        ],
      }),
    }),
  })
}

function completed() {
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

it('真实 SDK 审批，SQLite 重开恢复后只创建一份产物；拒绝则不创建', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-artifacts-')),
    db = join(dir, 'test.sqlite')
  let store = new AppStore(db)
  try {
    store.ensureSession('s', 'scope')
    let run = store.start('s', '创建文档')
    expect((await streamChat(store, run, creating(), env, 64000, () => {})).status).toBe('awaiting')
    expect(listArtifacts(store, 's')).toEqual([])
    const approval = store.pending(run.id)[0]
    expect(approval.tool).toBe('artifact_create')
    store.decide('s', approval.id, true)
    store.close()
    store = new AppStore(db)
    run = store.claim('s')
    expect((await streamChat(store, run, completed(), env, 64000, () => {})).status).toBe(
      'completed'
    )
    const [file] = listArtifacts(store, 's')
    expect(readArtifact(store, 's', file.id)).toMatchObject({
      name: '交付.md',
      content: '# 真实交付',
      version: 1,
    })
    expect(store.events('s', run.id).filter((x) => x.type === 'tool.completed')).toHaveLength(1)
    store.close()
    store = new AppStore(db)
    expect(listArtifacts(store, 's')).toHaveLength(1)
    store.ensureSession('denied', 'scope')
    run = store.start('denied', '拒绝创建文档')
    expect((await streamChat(store, run, creating(), env, 64000, () => {})).status).toBe('awaiting')
    store.decide('denied', store.pending(run.id)[0].id, false)
    expect(
      (await streamChat(store, store.claim('denied'), completed(), env, 64000, () => {})).status
    ).toBe('completed')
    expect(listArtifacts(store, 'denied')).toEqual([])
  } finally {
    store.close()
    await rm(dir, { recursive: true, force: true })
  }
})

it('产物保持会话边界、原子版本、文件名/长度限制，不随分支复制', () => {
  const store = new AppStore()
  try {
    store.ensureSession('s', 'scope')
    store.ensureSession('other', 'scope')
    const run = store.start('s', '创建')
    const file = createArtifact(store, run, { name: '报告.md', content: '# 内容' })
    expect(() => readArtifact(store, 'other', file.id)).toThrow('没有此产物')
    expect(() => createArtifact(store, run, { name: '../危险.txt', content: 'x' })).toThrow()
    expect(() => createArtifact(store, run, { name: '危险.html', content: 'x' })).toThrow()
    expect(() => createArtifact(store, run, { name: '坏\n名字.txt', content: 'x' })).toThrow()
    expect(() =>
      createArtifact(store, run, { name: '大.txt', content: '中'.repeat(artifactMaxBytes) })
    ).toThrow()
    expect(() => createArtifact(store, run, { name: '报告.md', content: 'x' })).toThrow('同名')
    expect(() => updateArtifact(store, 's', file.id, { expectedVersion: 1, content: 'x' })).toThrow(
      '未完成任务'
    )
    expect(
      updateArtifact(store, 's', file.id, { expectedVersion: 1, content: 'Agent 更新' }, run)
        .version
    ).toBe(2)
    store.complete(run, [...run.messages, { role: 'assistant', content: '已生成' }])
    expect(() =>
      updateArtifact(store, 'other', file.id, { expectedVersion: 2, content: 'x' })
    ).toThrow()
    expect(() => updateArtifact(store, 's', file.id, { expectedVersion: 1, content: 'x' })).toThrow(
      '版本'
    )
    expect(
      updateArtifact(store, 's', file.id, { expectedVersion: 2, content: '用户编辑' }).version
    ).toBe(3)
    expect(readArtifact(store, 's', file.id).content).toBe('用户编辑')
    store.forkSession('s', 'fork')
    expect(listArtifacts(store, 'fork')).toEqual([])
    store.updateSession('s', { archived: true })
    expect(() => updateArtifact(store, 's', file.id, { expectedVersion: 3, content: 'x' })).toThrow(
      '归档'
    )
    store.deleteSession('s')
    expect(store.db.prepare('SELECT count(*) AS n FROM artifacts').get()?.n).toBe(0)
  } finally {
    store.close()
  }
})

it('产物数量受限，失效任务与超出边界的执行不能写入', () => {
  const store = new AppStore()
  try {
    store.ensureSession('s', 'scope')
    const run = store.start('s', '创建')
    for (let index = 0; index < artifactMaxFiles; index++)
      createArtifact(store, run, { name: 'file-' + index + '.txt', content: 'x' })
    expect(() => createArtifact(store, run, { name: 'more.txt', content: 'x' })).toThrow('32 项')
    store.pause(run)
    expect(() => createArtifact(store, run, { name: 'more.txt', content: 'x' })).toThrow('不允许')
    expect(listArtifacts(store, 's')).toHaveLength(artifactMaxFiles)
  } finally {
    store.close()
  }
})

it('产物写入由现有副作用账本保护；取消、重复调用、扩展同名均安全处理', async () => {
  const store = new AppStore()
  try {
    store.ensureSession('s', 'scope')
    const run = store.start('s', '创建')
    const definitions = artifactTools(store, run)
    const guard = guardedTools(definitions, store, run.id, {}, new AbortController())
    const input = { name: '报告.txt', content: '内容' }
    const options = { toolCallId: 'create-1', messages: [], context: {} }
    await expect(
      guard.artifact_create.execute!(input, {
        ...options,
        abortSignal: AbortSignal.abort(),
      })
    ).rejects.toThrow()
    expect(listArtifacts(store, 's')).toEqual([])
    const first = await guard.artifact_create.execute!(input, options)
    expect(await guard.artifact_create.execute!(input, options)).toEqual(first)
    expect(listArtifacts(store, 's')).toHaveLength(1)
    const denied = guardedTools(
      definitions,
      store,
      run.id,
      { tools: { artifact_create: 'deny' } },
      new AbortController()
    )
    await expect(
      denied.artifact_create.execute!(
        { name: '拒绝.txt', content: '不会创建' },
        {
          ...options,
          toolCallId: 'create-2',
        }
      )
    ).rejects.toThrow('禁止')
    expect(listArtifacts(store, 's')).toHaveLength(1)
    const registry = new ExtensionRegistry()
    await expect(
      registry.add(
        {
          id: 'artifact-extension',
          setup(api) {
            api.registerTool(
              'artifact_read',
              tool({
                description: '同名工具不可冒充只读能力',
                inputSchema: z.object({}),
                execute: async () => 'not-executed',
              })
            )
          },
        },
        'fixture'
      )
    ).rejects.toThrow('冲突')
  } finally {
    store.close()
  }
})
