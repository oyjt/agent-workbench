import { afterEach, expect, it } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { simulateReadableStream } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { RunStore } from '../src/storage/store.ts'
import { AgentRuntime, type RunEvent } from '../src/runtime/index.ts'
import { createTools } from '../src/harness/tools.ts'

const dirs: string[] = []
async function paths() {
  const dir = await mkdtemp(join(tmpdir(), 'workbench-db-'))
  dirs.push(dir)
  return { db: join(dir, 'test.sqlite'), effect: join(dir, 'effect.txt') }
}
afterEach(async () => { await Promise.all(dirs.splice(0).map(p => rm(p, { recursive: true, force: true }))) })
function model() {
  return new MockLanguageModelV3({
    doStream: async () => ({ stream: simulateReadableStream({
      chunks: [
        { type: 'text-start', id: 't' },
        { type: 'text-delta', id: 't', delta: '已完成' },
        { type: 'text-end', id: 't' },
        { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage: {
          inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: 1, text: 1, reasoning: undefined },
        } },
      ],
    }) }),
  })
}
function checkpoint(db: string, effect: string, mode: string) {
  execFileSync(process.execPath, [fileURLToPath(new URL('./fixtures/checkpoint.ts', import.meta.url)), db, effect, mode])
}

it('SQLite 持久化完整已完成会话、隔离作用域和并发运行', async () => {
  const { db } = await paths()
  const store = new RunStore(db)
  const runtime = new AgentRuntime(model(), undefined, { store, session: 'default', scope: 'a' })
  await runtime.run('你好', () => {})
  runtime.close()
  const other = new RunStore(db)
  try {
    expect(() => other.ensureSession('default', 'b')).toThrow('配置不同')
    const reopened = new AgentRuntime(model(), undefined, { store: other, session: 'default', scope: 'a' })
    expect(reopened.transcript).toEqual([{ role: 'user', text: '你好' }, { role: 'assistant', text: '已完成' }])
    const pending = other.start('default', '第二个任务', 'direct')
    const concurrent = new RunStore(db)
    try {
      expect(() => concurrent.start('default', '另一请求', 'react')).toThrow()
      expect(() => concurrent.claim('default')).toThrow('运行')
      expect(() => concurrent.abandon('default')).toThrow('运行')
      other.pause(pending)
      expect(concurrent.claim('default').mode).toBe('direct')
    } finally { concurrent.close() }
  } finally { other.close() }
})

it('真实进程退出后，已落盘工具结果直接进入模型，绝不重放工具', async () => {
  const { db, effect } = await paths()
  checkpoint(db, effect, 'completed')
  const m = model()
  const runtime = new AgentRuntime(m, createTools({ sum: 'ask' }), { store: new RunStore(db), session: 'session', scope: 'scope' })
  try {
    expect(runtime.state.status).toBe('paused')
    let approvals = 0
    const events: RunEvent[] = []
    await runtime.resume(e => events.push(e), { approve: async () => { approvals++; return true } })
    expect(events.at(-1)?.type).toBe('done')
    expect(approvals).toBe(0)
    expect(JSON.stringify(m.doStreamCalls[0].prompt)).toContain('"value":"61"')
    expect(await readFile(effect, 'utf8')).toBe('executed\n')
    expect(runtime.state.status).toBe('idle')
    expect(runtime.messages).toHaveLength(4)
  } finally { runtime.close() }
})

it('真实进程在副作用和结果落盘之间退出，恢复会阻止重放并提示人工核实', async () => {
  const { db, effect } = await paths()
  checkpoint(db, effect, 'unknown')
  const m = model()
  const runtime = new AgentRuntime(m, createTools({}), { store: new RunStore(db), session: 'session', scope: 'scope' })
  try {
    const events: RunEvent[] = []
    await runtime.resume(e => events.push(e))
    expect(events.at(-1)).toMatchObject({ type: 'error', message: expect.stringContaining('不确定') })
    expect(m.doStreamCalls).toHaveLength(0)
    expect(await readFile(effect, 'utf8')).toBe('executed\n')
    await runtime.resume(() => {})
    expect(m.doStreamCalls).toHaveLength(0)
    runtime.abandon()
    expect(runtime.state.status).toBe('idle')
    expect(runtime.messages).toHaveLength(0)
  } finally { runtime.close() }
})

it('已持久化拒绝的工具在重启后不能通过更宽松权限触发执行', async () => {
  const { db, effect } = await paths()
  checkpoint(db, effect, 'denied')
  const m = model()
  const runtime = new AgentRuntime(m, createTools({}), { store: new RunStore(db), session: 'session', scope: 'scope' })
  try {
    await runtime.resume(() => {})
    expect(JSON.stringify(m.doStreamCalls[0].prompt)).toContain('用户未批准执行')
    expect(runtime.store.db.prepare("SELECT decision FROM approvals").get()?.decision).toBe('denied')
  } finally { runtime.close() }
})

it('模型失败时保存输入与检查点，重启后重新调用模型并完成', async () => {
  const { db } = await paths()
  const runtime = new AgentRuntime(new MockLanguageModelV3({ doStream: async () => { throw Error('temporary') } }), undefined, { store: new RunStore(db), session: 's', scope: 'x' })
  await runtime.run('保留任务', () => {})
  expect(runtime.state.status).toBe('paused')
  runtime.close()
  const m = model()
  const next = new AgentRuntime(m, undefined, { store: new RunStore(db), session: 's', scope: 'x' })
  try {
    await next.resume(() => {})
    expect(next.state.status).toBe('idle')
    expect(JSON.stringify(m.doStreamCalls[0].prompt)).toContain('保留任务')
  } finally { next.close() }
})
