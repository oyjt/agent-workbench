import { expect, it } from 'vitest'
import { MockLanguageModelV4 } from 'ai/test'
import { simulateReadableStream } from 'ai'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AppStore } from '@agent-workbench/core/storage/index'
import { streamChat, type Environment } from '@agent-workbench/core/agent/chat'
const usage = {
  inputTokens: { total: 5, noCache: 5, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
}
it('结构化人工回答写入 SQLite 后重启可恢复，不需要重复提问', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-question-')),
    db = join(dir, 'chat.sqlite')
  let store = new AppStore(db)
  const env: Environment = { tools: {}, policy: {}, close: async () => {} }
  try {
    store.ensureSession('s', 'scope')
    let run = store.start('s', '让我做选择')
    const model = new MockLanguageModelV4({
      doStream: async () => ({
        stream: simulateReadableStream({
          chunks: [
            {
              type: 'tool-call',
              toolCallId: 'question1',
              toolName: 'ask_user',
              input: JSON.stringify({
                question: '选择方向',
                options: ['甲', '乙'],
                allowCustom: false,
              }),
            },
            { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage },
          ],
        }),
      }),
    })
    expect((await streamChat(store, run, model, env, 64000, () => {})).status).toBe('awaiting')
    const pending = store.pending(run.id)[0]
    expect(() => store.decide('s', pending.id, true, '丙')).toThrow()
    store.decide('s', pending.id, true, '乙')
    store.close()
    store = new AppStore(db)
    run = store.claim('s')
    const answer = new MockLanguageModelV4({
      doStream: async (opts) => {
        expect(JSON.stringify(opts.prompt)).toContain('乙')
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: 'text-start', id: 't' },
              { type: 'text-delta', id: 't', delta: '已收到选择' },
              { type: 'text-end', id: 't' },
              { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage },
            ],
          }),
        }
      },
    })
    expect((await streamChat(store, run, answer, env, 64000, () => {})).status).toBe('completed')
    expect(JSON.stringify(store.history('s'))).toContain('已收到选择')
    expect(store.db.prepare('SELECT count(*) AS n FROM effects WHERE run=?').get(run.id)?.n).toBe(0)
  } finally {
    store.close()
    await rm(dir, { recursive: true, force: true })
  }
})
