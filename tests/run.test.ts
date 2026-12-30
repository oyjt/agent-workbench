import { it, expect } from 'vitest'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { AppStore } from '@agent-workbench/core/storage/index'
import { streamChat, type Environment } from '@agent-workbench/core/agent/chat'
import { MockLanguageModelV4 } from 'ai/test'
import { simulateReadableStream } from 'ai'
const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 2, text: 2, reasoning: 0 },
}
const plan = [
  { id: 'read', title: '阅读需求', status: 'succeeded' },
  { id: 'verify', title: '检查结果', status: 'pending' },
]
const env: Environment = { tools: {}, policy: {}, close: async () => {} }
function reply(): Awaited<ReturnType<MockLanguageModelV4['doStream']>> {
  return {
    stream: simulateReadableStream({
      chunks: [
        { type: 'text-start', id: 'txt' },
        { type: 'text-delta', id: 'txt', delta: '已完成' },
        { type: 'text-end', id: 'txt' },
        { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage },
      ],
    }),
  }
}
it('真实 SDK 计划工具、逐步持久化检查点与 SQLite 重开恢复', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-run-')),
    db = join(dir, 'db.sqlite')
  let store = new AppStore(db)
  try {
    store.ensureSession('s', 'scope')
    const run = store.start('s', '执行计划')
    let calls = 0
    const model = new MockLanguageModelV4({
      doStream: async () => {
        // 已报告用量的异常结束可安全人工恢复；未知请求由 storage/limits 测试覆盖。
        if (++calls > 1)
          return {
            stream: simulateReadableStream({
              chunks: [
                { type: 'text-start', id: 'partial' },
                { type: 'text-delta', id: 'partial', delta: '暂时无法完成' },
                { type: 'text-end', id: 'partial' },
                { type: 'finish', finishReason: { unified: 'other', raw: 'other' }, usage },
              ],
            }),
          }
        return {
          stream: simulateReadableStream({
            chunks: [
              {
                type: 'tool-call',
                toolCallId: 'plan-1',
                toolName: 'update_plan',
                input: JSON.stringify({ items: plan }),
              },
              { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage },
            ],
          }),
        }
      },
    })
    expect((await streamChat(store, run, model, env, 64000, () => {})).status).toBe('paused')
    expect(store.plan(run.id)).toEqual(plan)
    const events = store.events('s', run.id)
    expect(events.map((x) => x.type)).toContain('model.checkpoint')
    expect(events.map((x) => x.type)).toEqual(
      expect.arrayContaining([
        'model.started',
        'model.finished',
        'tool.execution.started',
        'tool.execution.finished',
      ])
    )
    expect(events.find((e) => e.type === 'tool.execution.finished')?.data).toMatchObject({
      tool: 'update_plan',
      status: 'completed',
      durationMs: expect.any(Number),
    })
    expect(events.findIndex((x) => x.type === 'model.response')).toBeLessThan(
      events.findIndex((x) => x.type === 'plan.updated')
    )
    expect(store.history('s')).toEqual([])
    store.close()
    store = new AppStore(db)
    const resumed = store.claim('s')
    expect(JSON.stringify(resumed.messages)).toContain('plan-1')
    expect(JSON.stringify(resumed.messages)).toContain('tool-result')
    const terminal = plan.map((item) => ({ ...item, status: 'succeeded' as const }))
    let resumedCalls = 0
    expect(
      await streamChat(
        store,
        resumed,
        new MockLanguageModelV4({
          doStream: async () =>
            ++resumedCalls === 1
              ? {
                  stream: simulateReadableStream({
                    chunks: [
                      {
                        type: 'tool-call',
                        toolCallId: 'plan-2',
                        toolName: 'update_plan',
                        input: JSON.stringify({ items: terminal }),
                      },
                      {
                        type: 'finish',
                        finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
                        usage,
                      },
                    ],
                  }),
                }
              : reply(),
        }),
        env,
        64000,
        () => {}
      )
    ).toEqual({ status: 'completed' })
    expect(store.history('s').filter((m) => JSON.stringify(m).includes('plan-1'))).toHaveLength(2)
    expect(store.listRuns('s')[0].plan).toEqual(terminal)
    expect(store.events('s', run.id, events.at(-1)!.id).map((x) => x.type)).toContain(
      'run.completed'
    )
    expect(() => store.events('other', run.id)).toThrow('运行不存在')
  } finally {
    store.close()
    await rm(dir, { recursive: true, force: true })
  }
})
it('真实独立进程在工具已提交但消息检查点丢失后退出：禁止新 callId 重放', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-orphan-')),
    db = join(dir, 'db.sqlite'),
    marker = join(dir, 'effect.txt')
  try {
    execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
   import {AppStore} from '@agent-workbench/core/storage/index';
   import {appendFileSync} from 'node:fs';
   const store=new AppStore(process.argv[1]);store.ensureSession('crash','scope');
   const run=store.start('crash','写入');
   store.claimEffect(run.id,'old-id','write',{path:'some'});
   appendFileSync(process.argv[2],'once');
   store.finishEffect(run.id,'old-id',{ok:true});
   process.exit(44);
  `,
        db,
        marker,
      ],
      { timeout: 20000 }
    )
  } catch (e) {
    expect((e as { status?: number }).status).toBe(44)
  }
  const store = new AppStore(db)
  try {
    const run = store.claim('crash')
    expect(run.status).toBe('reconcile')
    expect(() => store.claimEffect(run.id, 'new-id', 'write', { path: 'some' })).toThrow('所有权')
    expect(await readFile(marker, 'utf8')).toBe('once')
    expect(store.events('crash', run.id).map((e) => e.type)).toContain('tool.completed')
  } finally {
    store.close()
    await rm(dir, { recursive: true, force: true })
  }
})
it('计划不能跨会话或使用重复 ID', () => {
  const store = new AppStore()
  try {
    store.ensureSession('s', 'scope')
    const run = store.start('s', '计划')
    expect(() => store.updatePlan(run.id, [plan[0], plan[0]])).toThrow()
    store.updatePlan(run.id, plan)
    store.pause(run)
    expect(() => store.updatePlan(run.id, [])).toThrow('所有权')
  } finally {
    store.close()
  }
})

it('在途工具阻止完成，恢复后的新尝试不接受旧工具迟到事件', () => {
  const store = new AppStore()
  try {
    store.ensureSession('s', 'scope')
    const run = store.start('s', '读取事实')
    store.attempt(run)
    store.startToolTiming(run, 'slow-read', 'read_file')
    expect(() => store.complete(run, run.messages)).toThrow('未结束的工具')
    expect(store.state('s').status).toBe('running')
    store.pause(run)
    const resumed = store.claim('s')
    store.attempt(resumed)
    expect(resumed.attempts).toBeGreaterThan(run.attempts)
    const before = store.events('s', run.id)
    store.finishToolTiming(run, 'slow-read', 'read_file', 'completed', 100)
    expect(store.events('s', run.id)).toEqual(before)
    expect(() =>
      store.recordActivity(run, { run: run.id, phase: 'settling', at: Date.now() })
    ).toThrow('尝试已失效')
    expect(() => store.checkpoint(run, run.messages)).toThrow('尝试已失效')
    expect(() => store.complete(run, run.messages)).toThrow('尝试已失效')
    store.complete(resumed, [...resumed.messages, { role: 'assistant', content: '已重新核实' }])
    expect(store.state('s').status).toBe('idle')
    expect(
      store.events('s', run.id).filter((event) => event.type === 'run.completed')
    ).toHaveLength(1)
  } finally {
    store.close()
  }
})
