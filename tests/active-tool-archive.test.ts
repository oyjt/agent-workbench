import { expect, it, vi } from 'vitest'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MockLanguageModelV4 } from 'ai/test'
import { simulateReadableStream, tool, type ModelMessage } from 'ai'
import { z } from 'zod'
import { AppStore } from '@agent-workbench/core/storage/index'
import { openEnvironment } from '@agent-workbench/core/agent/environment'
import { streamChat } from '@agent-workbench/core/agent/chat'
import { compactSession } from '@agent-workbench/core/agent/context-snapshot'

const usage = {
  inputTokens: { total: 20, noCache: 20, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 4, text: 4, reasoning: undefined },
}
const finish = (reason: 'stop' | 'tool-calls') => ({
  type: 'finish' as const,
  finishReason: { unified: reason, raw: reason },
  usage,
})

it.each([true, false])(
  '真实 64 KiB 文件：归档读取许可=%s，当前 Run 有界投影且保留原始结果',
  async (allowed) => {
    const root = await mkdtemp(join(tmpdir(), 'aw-active-archive-'))
    const db = join(root, 'state.sqlite')
    const tail = '真实尾部🚀'
    const text = 'x'.repeat(65536 - Buffer.byteLength(tail)) + tail
    await writeFile(join(root, 'fixture.txt'), text)
    let store = new AppStore(db)
    const env = await openEnvironment({
      AGENT_WORKSPACE: root,
      AGENT_WORKSPACE_MODE: 'read-only',
      ...(allowed
        ? {}
        : { AGENT_PERMISSIONS: JSON.stringify({ tools: { read_context: 'deny' } }) }),
    })
    try {
      store.ensureSession('s', 'scope')
      store.ensureSession('other', 'scope')
      const run = store.start('s', '读取合成大文件', undefined, 'off')
      let calls = 0,
        archiveId = ''
      const model = new MockLanguageModelV4({
        doStream: async (options) => {
          calls++
          if (calls === 1)
            return {
              stream: simulateReadableStream({
                chunks: [
                  {
                    type: 'tool-call',
                    toolCallId: 'read',
                    toolName: 'read_file',
                    input: '{"path":"fixture.txt"}',
                  },
                  finish('tool-calls'),
                ],
              }),
            }
          if (calls === 2) {
            const prompt = JSON.stringify(options.prompt)
            const id = prompt.match(/已归档工具返回值 ID=([a-f0-9]{64})/)?.[1]
            expect(id).toBeTruthy()
            archiveId = id!
            expect(prompt).not.toContain(text)
            expect(prompt.length).toBeLessThan(16000)
            return {
              stream: simulateReadableStream({
                chunks: [
                  {
                    type: 'tool-call',
                    toolCallId: 'read-archive',
                    toolName: 'read_context',
                    input: JSON.stringify({ id, query: tail }),
                  },
                  finish('tool-calls'),
                ],
              }),
            }
          }
          expect(JSON.stringify(options.prompt)).toContain(tail)
          return {
            stream: simulateReadableStream({
              chunks: [
                { type: 'text-start', id: 't' },
                { type: 'text-delta', id: 't', delta: '已读取真实尾部' },
                { type: 'text-end', id: 't' },
                finish('stop'),
              ],
            }),
          }
        },
      })
      const result = await streamChat(store, run, model, env, 64000, () => {})
      const events = store.events('s', run.id)
      const archived = events.filter((e) => e.type === 'context.archived')
      if (!allowed) {
        expect(result.status).toBe('paused')
        expect(store.state('s')).toMatchObject({ id: run.id, reason: 'budget-context' })
        expect(calls).toBe(1)
        expect(archived).toHaveLength(0)
        expect(store.db.prepare('SELECT count(*) n FROM context_archives').get()?.n).toBe(0)
        return
      }
      expect(result.status, result.message).toBe('completed')
      expect(calls).toBe(3)
      expect(archived).toHaveLength(1)
      expect(archived[0].data).toMatchObject({
        id: archiveId,
        callId: 'read',
        tool: 'read_file',
        upstreamTruncated: 'unknown',
      })
      expect(JSON.stringify(archived[0])).not.toContain(text)
      expect(JSON.stringify(store.history('s'))).toContain(text)
      store.close()
      store = new AppStore(db)
      expect(JSON.stringify(store.history('s'))).toContain(text)
      expect(store.readContextArchive('s', archiveId, 0, tail)).toMatchObject({
        matched: true,
        text: expect.stringContaining(tail),
      })
      expect(() => store.readContextArchive('other', archiveId)).toThrow('当前会话')
      expect(store.events('s', run.id).filter((e) => e.type === 'context.archived')).toHaveLength(1)
    } finally {
      await env.close()
      store.close()
      await rm(root, { recursive: true, force: true })
    }
  }
)

it('真实归档按 UTF-8 字节限额、去重与查询；手动归档超限整体回滚', () => {
  const store = new AppStore()
  try {
    store.ensureSession('s', 'scope')
    const id = store.archiveContext('s', '🚀'.repeat(4000))
    expect(store.archiveContext('s', '🚀'.repeat(4000))).toBe(id)
    const one = store.readContextArchive('s', id)
    expect(Buffer.byteLength(one.text)).toBeLessThanOrEqual(10 * 1024)
    expect(one.nextOffset).not.toBeNull()
    const two = store.readContextArchive('s', id, one.nextOffset!)
    expect(one.text + two.text).toBe(JSON.stringify('🚀'.repeat(4000)))
    expect(() => store.readContextArchive('s', id, 2)).toThrow('位置')
    expect(() => store.readContextArchive('s', id, 0, '\uDC00')).toThrow('查询')
    expect(store.readContextArchive('s', id, 0, '不存在')).toMatchObject({
      matched: false,
      nextOffset: null,
    })
    expect(() => store.archiveContext('s', '中'.repeat(400000))).toThrow('安全上限')
    const run = store.start('s', '测试')
    const newOutput = { type: 'text' as const, value: 'a'.repeat(2000) }
    const raw: ModelMessage[] = [
      ...run.messages,
      {
        role: 'assistant',
        content: [
          { type: 'tool-call', toolCallId: 'd', toolName: 'read_file', input: { path: 'fixture' } },
        ],
      },
      {
        role: 'tool',
        content: [
          { type: 'tool-result', toolCallId: 'd', toolName: 'read_file', output: newOutput },
        ],
      },
      { role: 'assistant', content: '完成' },
    ]
    store.complete(run, raw)
    // 人工建立仅用于配额边界的合成记录；没有真实文件或外部操作。
    store.db
      .prepare('INSERT INTO context_archives(session,id,content) VALUES(?,?,?)')
      .run('s', 'quota-fixture', 'q'.repeat(64 * 1024 * 1024 - 16002))
    const before = store.db.prepare('SELECT count(*) n FROM context_archives').get()?.n
    expect(() => compactSession(store, 's', 4000, 'manual')).toThrow('安全上限')
    expect(store.db.prepare('SELECT count(*) n FROM context_archives').get()?.n).toBe(before)
    expect(store.contextSnapshot('s')).toBeNull()
  } finally {
    store.close()
  }
})

it('归档只接受当前真实所有者、唯一配对的持久工具结果；拒绝伪造来源和重复 Call ID', () => {
  const store = new AppStore()
  try {
    store.ensureSession('s', 'scope')
    store.ensureSession('other', 'scope')
    const run = store.start('s', '测试')
    const output = { type: 'text' as const, value: 'x'.repeat(20000) }
    const exchange: ModelMessage[] = [
      {
        role: 'assistant',
        content: [
          { type: 'tool-call', toolCallId: 'd', toolName: 'read_file', input: { path: 'fixture' } },
        ],
      },
      {
        role: 'tool',
        content: [{ type: 'tool-result', toolCallId: 'd', toolName: 'read_file', output }],
      },
    ]
    expect(store.archiveToolOutputs(run, [{ callId: 'd', tool: 'read_file', output }]).size).toBe(0)
    store.checkpoint(run, [...run.messages, ...exchange, ...exchange])
    expect(store.archiveToolOutputs(run, [{ callId: 'd', tool: 'read_file', output }]).size).toBe(0)
    store.checkpoint(run, [...run.messages, ...exchange])
    expect(
      store
        .archiveToolOutputs(run, [
          { callId: 'd', tool: 'read_file', output: { type: 'text', value: 'forged' } },
        ])
        .get('d')
    ).toBeUndefined()
    expect(() =>
      store.archiveToolOutputs({ ...run, session: 'other' }, [
        { callId: 'd', tool: 'read_file', output },
      ])
    ).toThrow('会话')
    expect(store.archiveToolOutputs(run, [{ callId: 'd', tool: 'read_file', output }]).size).toBe(0)
    store.startToolTiming(run, 'd', 'read_file')
    store.finishToolTiming(run, 'd', 'read_file', 'completed', 1)
    const repeated = { callId: 'd', tool: 'read_file', output }
    expect(store.archiveToolOutputs(run, [repeated, repeated]).size).toBe(0)
    expect(() => store.archiveToolOutputs(run, Array(33).fill(repeated))).toThrow('安全上限')
    const id = store.archiveToolOutputs(run, [{ callId: 'd', tool: 'read_file', output }]).get('d')
    expect(id).toBeTruthy()
    expect(
      store.archiveToolOutputs(run, [{ callId: 'd', tool: 'read_file', output }]).get('d')
    ).toBe(id)
    expect(store.events('s', run.id).filter((e) => e.type === 'context.archived')).toHaveLength(1)
    expect(() =>
      store.archiveToolOutputs({ ...run, attempts: run.attempts + 1 }, [
        { callId: 'd', tool: 'read_file', output },
      ])
    ).toThrow('尝试')
  } finally {
    store.close()
  }
})

it('真实 SDK 审批恢复后的大输出归档：副作用只执行一次，重开同会话继续读取，删除时级联', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aw-active-effect-'))
  const db = join(root, 'state.sqlite')
  let store = new AppStore(db)
  let executions = 0
  const body = '日志'.repeat(20000) + '独立末尾'
  const env = {
    tools: {
      mcp_fixture_log: tool({
        description: '合成副作用',
        inputSchema: z.object({}),
        execute: async () => {
          executions++
          return { text: body, truncated: false }
        },
      }),
    },
    policy: {},
    close: async () => {},
  }
  try {
    store.ensureSession('s', 'scope')
    const run = store.start('s', '执行合成任务', undefined, 'off')
    const first = new MockLanguageModelV4({
      doStream: async () => ({
        stream: simulateReadableStream({
          chunks: [
            { type: 'tool-call', toolCallId: 'effect', toolName: 'mcp_fixture_log', input: '{}' },
            finish('tool-calls'),
          ],
        }),
      }),
    })
    expect((await streamChat(store, run, first, env, 64000, () => {})).status).toBe('awaiting')
    expect(executions).toBe(0)
    store.decide('s', store.pending(run.id)[0].id, true)
    store.close()
    store = new AppStore(db)
    const resumed = store.claim('s')
    let id = ''
    const second = new MockLanguageModelV4({
      doStream: async (options) => {
        const payload = JSON.stringify(options.prompt)
        id = payload.match(/已归档工具返回值 ID=([a-f0-9]{64})/)?.[1] ?? ''
        expect(id).toBeTruthy()
        expect(payload).not.toContain(body)
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: 'text-start', id: 't' },
              { type: 'text-delta', id: 't', delta: '完成' },
              { type: 'text-end', id: 't' },
              finish('stop'),
            ],
          }),
        }
      },
    })
    expect((await streamChat(store, resumed, second, env, 64000, () => {})).status).toBe(
      'completed'
    )
    expect(executions).toBe(1)
    expect(store.events('s', run.id).filter((e) => e.type === 'context.archived')).toHaveLength(1)
    expect(
      store.db.prepare('SELECT status FROM effects WHERE run=? AND call_id=?').get(run.id, 'effect')
        ?.status
    ).toBe('done')
    expect(JSON.stringify(store.history('s'))).toContain(body)
    store.close()
    store = new AppStore(db)
    // 下一轮仅用同会话已经证明的归档，既不执行原工具也不建立新来源。
    const later = store.start('s', '查看上次记录', undefined, 'off')
    const third = new MockLanguageModelV4({
      doStream: async (options) => {
        expect(JSON.stringify(options.prompt)).toContain(id)
        expect(JSON.stringify(options.prompt)).not.toContain(body)
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: 'text-start', id: 't' },
              { type: 'text-delta', id: 't', delta: '已查看' },
              { type: 'text-end', id: 't' },
              finish('stop'),
            ],
          }),
        }
      },
    })
    expect((await streamChat(store, later, third, env, 64000, () => {})).status).toBe('completed')
    expect(executions).toBe(1)
    expect(store.events('s', later.id).filter((e) => e.type === 'context.archived')).toHaveLength(0)
    expect(store.readContextArchive('s', id, 0, '独立末尾')).toMatchObject({ matched: true })
    store.deleteSession('s')
    expect(store.db.prepare('SELECT count(*) n FROM context_archives').get()?.n).toBe(0)
  } finally {
    store.close()
    await rm(root, { recursive: true, force: true })
  }
})

it.each(['请阅读 https://8.8.8.8/archive-fixture 并总结', '联网核实原文事实'])(
  '实际公网读取工具获得大型正文，归档投影保留正文证据：%s',
  async (question) => {
    const env = await openEnvironment({})
    const store = new AppStore()
    const url = 'https://8.8.8.8/archive-fixture'
    const body = '合成原文'.repeat(3900) + '真实尾部'
    let requests = 0,
      calls = 0
    const originalFetch = globalThis.fetch
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === url) {
        requests++
        return new Response(body, { headers: { 'content-type': 'text/plain; charset=utf-8' } })
      }
      return originalFetch(input, init)
    })
    try {
      store.ensureSession('s', 'scope')
      const run = store.start('s', question, undefined, 'auto', {
        chatMode: 'agent',
      })
      const model = new MockLanguageModelV4({
        doStream: async (options) => {
          if (++calls === 1)
            return {
              stream: simulateReadableStream({
                chunks: [
                  {
                    type: 'tool-call',
                    toolCallId: 'fetch',
                    toolName: 'web_fetch',
                    input: JSON.stringify({ url }),
                  },
                  finish('tool-calls'),
                ],
              }),
            }
          const input = JSON.stringify(options.prompt)
          expect(input).toContain('已归档工具返回值 ID=')
          expect(input).toContain(url)
          expect(input).not.toContain(body)
          return {
            stream: simulateReadableStream({
              chunks: [
                { type: 'text-start', id: 't' },
                { type: 'text-delta', id: 't', delta: '阅读完成' },
                { type: 'text-end', id: 't' },
                finish('stop'),
              ],
            }),
          }
        },
      })
      const completed = await streamChat(store, run, model, env, 64000, () => {})
      expect(completed.status, completed.message).toBe('completed')
      expect(requests).toBe(1)
      expect(calls).toBe(2)
      expect(store.webRunSources(run.id).map((source) => source.url)).toContain(url)
      expect(
        store.events('s', run.id).find((event) => event.type === 'context.archived')?.data
      ).toMatchObject({ tool: 'web_fetch', upstreamTruncated: 'no' })
      expect(
        store.events('s', run.id).find((event) => event.type === 'run.delivery_checked')?.data
      ).toMatchObject({ category: 'online', outcome: 'verified', sourceEvidence: 'body' })
      expect(JSON.stringify(store.history('s'))).toContain(body)
    } finally {
      vi.unstubAllGlobals()
      store.close()
      await env.close()
    }
  }
)
