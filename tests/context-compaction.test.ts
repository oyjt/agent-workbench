import { expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ModelMessage } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { simulateReadableStream } from 'ai'
import { AppStore } from '@agent-workbench/core/storage/index'
import {
  compactSession,
  prepareContext,
  inspectContextProjection,
  restoreContext,
  resetContextProjection,
} from '@agent-workbench/core/agent/context-snapshot'
import { contextChars } from '@agent-workbench/core/agent/context'
import { streamChat, type Environment } from '@agent-workbench/core/agent/chat'
import { stableHash } from '@agent-workbench/core/agent/prompt'

const env: Environment = { tools: {}, policy: {}, close: async () => {} }
const usage = {
  inputTokens: { total: 100, noCache: 100, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 12, text: 12, reasoning: 0 },
}
const model = (text: string) =>
  new MockLanguageModelV4({
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [
          { type: 'text-start', id: 'text' },
          { type: 'text-delta', id: 'text', delta: text },
          { type: 'text-end', id: 'text' },
          { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage },
        ],
      }),
    }),
  })
const turn = { chatMode: 'chat' as const }

it('已完成旧助手文本的确定性投影保留用户和最近轮、无需额外模型调用', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'awb-compaction-'))
  const db = join(dir, 'test.sqlite')
  let store = new AppStore(db)
  try {
    store.ensureSession('text', 'scope')
    for (let i = 0; i < 8; i++) {
      const run = store.start('text', '原始约束 ' + i, undefined, 'off', turn)
      const response = model('第' + i + '轮回答：' + '长'.repeat(7900))
      expect((await streamChat(store, run, response, env, 64000, () => {})).status).toBe(
        'completed'
      )
    }
    const raw = store.history('text')
    expect(raw).toHaveLength(16)
    const hash = stableHash(raw)
    expect(store.coldTextCandidates('text', raw, 32)).toEqual([1, 3, 5, 7, 9, 11, 13])
    const before = inspectContextProjection(store, 'text', 64000, null, false, undefined, true)
    expect(before).toMatchObject({ compaction: 'candidate', coldTextCandidates: 7 })
    expect(store.contextSnapshot('text')).toBeNull()
    const run = store.start('text', '请继续', undefined, 'off', turn, undefined, {
      budget: 64000,
      archiveAvailable: false,
    })
    expect(store.contextSnapshot('text')?.sourceHash).toBe('safe-v2:' + hash)
    const projected = prepareContext(store, run, false)
    expect(contextChars(projected)).toBeLessThan(16000)
    expect(projected[0]).toEqual(raw[0])
    expect(projected[14]).toEqual(raw[14])
    expect(projected[15]).toEqual(raw[15])
    expect(projected[16]).toEqual(run.messages[16])
    expect(JSON.stringify(projected[1])).toContain('不是摘要')
    expect(JSON.stringify(projected[1])).not.toContain('read_context')
    const withArchive = prepareContext(store, run, true)
    expect(JSON.stringify(withArchive[1])).toContain('read_context')
    const archived = store.readContextArchive('text', stableHash(raw[1]))
    expect(archived.text + (archived.nextOffset === null ? '' : '')).toContain('第0轮回答')
    const next = model('继续回答')
    expect((await streamChat(store, run, next, env, 64000, () => {})).status).toBe('completed')
    expect(next.doStreamCalls).toHaveLength(1)
    expect(stableHash(store.history('text').slice(0, 16))).toBe(hash)
    expect(store.usage('text').compactions).toHaveLength(1)
    expect(store.usage('text').compactions[0]).toMatchObject({
      trigger: 'auto',
      coldTextArchived: 7,
    })
    store.forkSession('text', 'branch')
    expect(store.contextSnapshot('branch')).toBeNull()
    expect(restoreContext(store, 'branch', store.history('branch'), false)).toEqual(
      store.history('branch')
    )
    expect(compactSession(store, 'branch', 64000, 'manual', false, true)).toBeNull()
    store.close()
    store = new AppStore(db)
    expect(stableHash(store.history('text').slice(0, 16))).toBe(hash)
    expect(store.contextSnapshot('text')?.sourceHash).toBe('safe-v2:' + hash)
    // 暂停/未知副作用仍由既有守卫锁定手动压缩与撤销，不写原始历史。
    const pending = store.start('text', '等待核实')
    expect(() => resetContextProjection(store, 'text')).toThrow('任务')
    expect(() => compactSession(store, 'text', 64000, 'manual', false, true)).toThrow('任务')
    expect(store.claimEffect(pending.id, 'uncertain', 'external_write', { value: 1 }).kind).toBe(
      'execute'
    )
    store.pause(pending)
    expect(() => resetContextProjection(store, 'text')).toThrow('任务')
    expect(store.contextSnapshot('text')?.sourceHash).toBe('safe-v2:' + hash)
    expect(store.db.prepare('SELECT status FROM effects WHERE run=?').get(pending.id)?.status).toBe(
      'unknown'
    )
  } finally {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('混合 v2 只接受可重构且归档存在的工具结果，来源轮及越权路径保留原文', async () => {
  const store = new AppStore()
  try {
    store.ensureSession('mixed', 'scope')
    const first = store.start('mixed', '旧用户原文约束', undefined, 'off', turn)
    expect(
      (
        await streamChat(
          store,
          first,
          model('早期普通回答：' + '长'.repeat(2000)),
          env,
          64000,
          () => {}
        )
      ).status
    ).toBe('completed')
    const source = store.start('mixed', '带来源的回答', undefined, 'off', turn)
    store.recordWebSource(source.id, { url: 'https://example.com/source', title: '来源' })
    expect(
      (
        await streamChat(
          store,
          source,
          model('来源回答：' + '源'.repeat(2000)),
          env,
          64000,
          () => {}
        )
      ).status
    ).toBe('completed')
    const tool = store.start('mixed', '工作区数据')
    const originalOutput = { type: 'text' as const, value: '完整工具证据'.repeat(2000) }
    const messages: ModelMessage[] = [
      ...tool.messages,
      {
        role: 'assistant',
        content: [
          {
            type: 'tool-call',
            toolCallId: 'original-id',
            toolName: 'read_file',
            input: { path: 'README.md' },
          },
        ],
      },
      {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: 'original-id',
            toolName: 'read_file',
            output: originalOutput,
          },
        ],
      },
      { role: 'assistant', content: '关键决策：原工具已完成。' },
    ]
    store.complete(tool, messages)
    const final = store.start('mixed', '最近完整轮', undefined, 'off', turn)
    expect(
      (await streamChat(store, final, model('最近完整回答'), env, 64000, () => {})).status
    ).toBe('completed')
    const raw = store.history('mixed')
    expect(store.coldTextCandidates('mixed', raw, 32)).toEqual([1])
    expect(compactSession(store, 'mixed', 64000, 'manual', true, true)?.coldTextArchived).toBe(1)
    const snapshot = store.contextSnapshot('mixed')!
    expect(snapshot.sourceHash).toBe('safe-v2:' + stableHash(raw))
    expect(snapshot.messages[3]).toEqual(raw[3])
    expect(snapshot.messages[raw.length - 1]).toEqual(raw[raw.length - 1])
    const toolIndex = raw.findIndex((m) => m.role === 'tool')
    expect(restoreContext(store, 'mixed', raw, false)[toolIndex]).toEqual(raw[toolIndex])
    expect(restoreContext(store, 'mixed', raw, true)[toolIndex]).not.toEqual(raw[toolIndex])
    const tampered = structuredClone(snapshot.messages)
    const replacement = tampered[toolIndex]
    if (replacement.role !== 'tool') throw Error('fixture tool')
    const part = replacement.content[0]
    if (part.type !== 'tool-result') throw Error('fixture tool result')
    part.toolCallId = 'tampered-id'
    store.db
      .prepare('UPDATE context_snapshots SET messages=? WHERE session=?')
      .run(JSON.stringify(tampered), 'mixed')
    expect(restoreContext(store, 'mixed', raw, true)).toEqual(raw)
    store.db
      .prepare('UPDATE context_snapshots SET messages=? WHERE session=?')
      .run(JSON.stringify(snapshot.messages), 'mixed')
    store.db
      .prepare('DELETE FROM context_archives WHERE session=? AND id=?')
      .run('mixed', stableHash(originalOutput))
    expect(restoreContext(store, 'mixed', raw, true)).toEqual(raw)
    expect(resetContextProjection(store, 'mixed')?.trigger).toBe('restore')
    expect(store.contextSnapshot('mixed')).toBeNull()
    expect(store.history('mixed')).toEqual(raw)
    expect(store.hasContextArchive('mixed', raw[1])).toBe(true)
  } finally {
    store.close()
  }
})
