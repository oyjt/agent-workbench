import { it, expect } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Hono } from 'hono'
import { MockLanguageModelV4 } from 'ai/test'
import { simulateReadableStream, tool } from 'ai'
import { z } from 'zod'
import { AppStore } from '@agent-workbench/core/storage/index'
import {
  listMemory,
  saveMemory,
  editMemory,
  deleteMemory,
} from '@agent-workbench/core/storage/memory'
import { listTasks, taskPulse } from '@agent-workbench/core/storage/task-center'
import { streamChat } from '@agent-workbench/core/agent/chat'
import { guardedTools } from '@agent-workbench/core/tools/effect-guard'
import { timedTools } from '../packages/core/src/agent/tool-timing.ts'
import { mountWorkbenchCenter } from '../apps/server/src/workbench-center.ts'

it('真实 FTS5 中文字面搜索、scope 隔离、重新打开和明确删除', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-memory-'))
  const db = join(dir, 'db')
  let store = new AppStore(db)
  try {
    store.ensureSession('a', 'scope-a')
    store.ensureSession('b', 'scope-a')
    store.ensureSession('c', 'scope-c')
    const item = saveMemory(store, 'a', '项目说明文档优先中文 "OR"')
    expect(saveMemory(store, 'a', item.text)).toEqual(item)
    saveMemory(store, 'c', '项目说明文档：别的项目')
    expect(() => saveMemory(store, 'a', 'API_KEY: sk-123456789012345')).toThrow('敏感')
    expect(listMemory(store, 'b', '说明文档')).toEqual([item])
    expect(listMemory(store, 'b', '中文')).toEqual([item])
    expect(listMemory(store, 'b', '"OR"')).toEqual([item])
    expect(listMemory(store, 'c', '优先中文')).toEqual([])
    expect(listMemory(store, 'b', '" OR *')).toEqual([])
    expect(deleteMemory(store, 'c', item.id)).toBe(false)
    store.close()
    store = new AppStore(db)
    expect(listMemory(store, 'b', '说明文档')).toEqual([item])
    expect(deleteMemory(store, 'b', item.id)).toBe(true)
    expect(listMemory(store, 'a', '说明文档')).toEqual([])
    expect(listMemory(store, 'c', '说明文档')).toHaveLength(1)
  } finally {
    store.close()
    await rm(dir, { recursive: true, force: true })
  }
})

it('用户通过 HTTP 保存删除记忆，Agent 仅搜索本 scope，真实 SDK 流式结果和耗时持久化', async () => {
  const store = new AppStore()
  try {
    store.ensureSession('a', 'scope-a')
    store.ensureSession('b', 'scope-a')
    store.ensureSession('c', 'scope-c')
    const app = new Hono()
    mountWorkbenchCenter(app, store, (id) => store.session(id))
    const response = await app.request('/api/sessions/a/memory', {
      method: 'POST',
      body: JSON.stringify({ text: '前端项目文档使用中文', confirmed: true }),
      headers: { 'content-type': 'application/json' },
    })
    expect(response.status).toBe(201)
    const item = await response.json()
    saveMemory(store, 'c', '前端项目隐藏记录')
    const run = store.start('b', '查询前端项目偏好')
    let calls = 0
    const usage = {
      inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 2, text: 2, reasoning: 0 },
    }
    const model = new MockLanguageModelV4({
      doStream: async (options) => {
        expect(JSON.stringify(options.tools)).toContain('search_memory')
        expect(JSON.stringify(options.tools)).not.toContain('save_memory')
        if (++calls === 1)
          return {
            stream: simulateReadableStream({
              chunks: [
                {
                  type: 'tool-call',
                  toolCallId: 'memory-1',
                  toolName: 'search_memory',
                  input: JSON.stringify({ query: '前端项目' }),
                },
                {
                  type: 'finish',
                  finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
                  usage,
                },
              ],
            }),
          }
        expect(JSON.stringify(options.prompt)).toContain('前端项目文档使用中文')
        expect(JSON.stringify(options.prompt)).not.toContain('前端项目隐藏记录')
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: 'text-start', id: 'text' },
              { type: 'text-delta', id: 'text', delta: '已读取用户记忆' },
              { type: 'text-end', id: 'text' },
              { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage },
            ],
          }),
        }
      },
    })
    const result = await streamChat(
      store,
      run,
      model,
      { tools: {}, policy: {}, close: async () => {} },
      64000,
      () => {}
    )
    expect(result.status).toBe('completed')
    expect(store.usage('b').toolTimings).toEqual([
      expect.objectContaining({
        tool: 'search_memory',
        status: 'completed',
        durationMs: expect.any(Number),
      }),
    ])
    const list = await app.request('/api/sessions/b/memory?q=前端项目')
    expect(await list.json()).toEqual([item])
    expect(
      await (
        await app.request('/api/sessions/c/memory/' + item.id + '/delete', {
          method: 'POST',
          body: '{}',
        })
      ).json()
    ).toEqual({ deleted: false })
    expect(
      await (
        await app.request('/api/sessions/b/memory/' + item.id + '/delete', {
          method: 'POST',
          body: '{}',
        })
      ).json()
    ).toEqual({ deleted: true })
    expect(await (await app.request('/api/sessions/a/memory')).json()).toEqual([])
  } finally {
    store.close()
  }
})

it('任务中心复用已持久状态与审批，不读取工具参数或重放；后台命令和历史任务可定位', () => {
  const store = new AppStore()
  try {
    for (const id of ['a', 'b', 'c']) store.ensureSession(id, 'scope')
    const pending = store.start('a', '待审批任务')
    store.waiting(pending, pending.messages, [
      { id: 'approval', toolCallId: 'call', tool: 'write', input: { secret: 'hidden' } },
    ])
    const completed = store.start('b', '完成任务')
    store.complete(completed, completed.messages)
    const running = store.start('c', '后台任务')
    const job = store.createJob(running, 'lint')
    const items = listTasks(store)
    expect(items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          session: 'a',
          kind: 'run',
          status: 'awaiting',
          pendingApprovals: 1,
          id: pending.id,
        }),
        expect.objectContaining({
          session: 'b',
          kind: 'run',
          status: 'completed',
          id: completed.id,
        }),
        expect.objectContaining({ session: 'c', kind: 'job', status: 'running', id: job }),
      ])
    )
    expect(JSON.stringify(items)).not.toContain('hidden')
    store.pause(running)
    expect(listTasks(store)).toContainEqual(
      expect.objectContaining({ session: 'c', kind: 'run', status: 'paused' })
    )
    expect(store.state('a').status).toBe('awaiting')
  } finally {
    store.close()
  }
})

it('工具耗时仅记录实际执行，不计审批拒绝或缓存复用，失败和取消明确', async () => {
  const store = new AppStore()
  try {
    store.ensureSession('s', 'scope')
    const run = store.start('s', '任务')
    store.attempt(run)
    const abort = new AbortController()
    let effects = 0
    const guarded = guardedTools(
      timedTools(
        {
          write: tool({
            description: '写入测试',
            inputSchema: z.object({}),
            execute: async (input: Record<string, never>) => ({ ...input, count: ++effects }),
          }),
          denied: tool({
            inputSchema: z.object({}),
            execute: async (input: Record<string, never>) => ({ ...input, denied: false }),
          }),
          read_file: tool({
            inputSchema: z.object({}),
            execute: async (input: Record<string, never>): Promise<string> => {
              expect(input).toEqual({})
              throw Error('测试失败')
            },
          }),
          list_files: tool({
            inputSchema: z.object({}),
            execute: async (input: Record<string, never>): Promise<string> => {
              expect(input).toEqual({})
              throw Error('取消')
            },
          }),
        },
        store,
        run
      ),
      store,
      run.id,
      { tools: { denied: 'deny' } },
      abort
    )
    const options = { toolCallId: 'write-id', messages: [], context: undefined }
    expect(await guarded.write.execute!({}, options)).toEqual({ count: 1 })
    expect(await guarded.write.execute!({}, options)).toEqual({ count: 1 })
    await expect(guarded.denied.execute!({}, { ...options, toolCallId: 'deny' })).rejects.toThrow(
      '禁止'
    )
    await expect(
      guarded.read_file.execute!({}, { ...options, toolCallId: 'fail' })
    ).rejects.toThrow('测试失败')
    const cancelled = new AbortController()
    cancelled.abort()
    await expect(
      guarded.list_files.execute!(
        {},
        { ...options, toolCallId: 'cancel', abortSignal: cancelled.signal }
      )
    ).rejects.toThrow('取消')
    expect(store.usage('s').toolTimings).toEqual([
      expect.objectContaining({ tool: 'list_files', status: 'cancelled' }),
      expect.objectContaining({ tool: 'read_file', status: 'failed' }),
      expect.objectContaining({ tool: 'write', status: 'completed' }),
    ])
    expect(effects).toBe(1)
    // 进程遗留的开始记录不可解释为零耗时。
    store.db
      .prepare(
        "INSERT INTO tool_timings(run,attempt,call_id,tool,started,status) VALUES(?,?,?,?,?,'started')"
      )
      .run(run.id, run.attempts, 'crash', 'read_file', Date.now())
    expect(store.usage('s').toolTimings[0]).toMatchObject({ status: 'started', durationMs: null })
  } finally {
    store.close()
  }
})

it('显式确认、来源/作用域、事务编辑、过期版本和 FTS 持久化', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-memory-edit-')),
    db = join(dir, 'db')
  let store = new AppStore(db)
  try {
    for (const id of ['a', 'b', 'c']) store.ensureSession(id, id === 'c' ? 'other' : 'same')
    store.updateSession('a', { title: '来源会话' })
    store.updateSession('b', { title: '编辑会话' })
    const app = new Hono()
    app.onError((_, c) => c.json({ error: 'invalid' }, 400))
    mountWorkbenchCenter(app, store, (id) => store.session(id))
    const request = (id: string, suffix: string, body: unknown) =>
      app.request('/api/sessions/' + id + '/memory' + suffix, {
        method: 'POST',
        body: JSON.stringify(body),
        headers: { 'content-type': 'application/json' },
      })
    expect((await request('a', '', { text: '未确认' })).status).toBe(400)
    const created = await request('a', '', { text: '项目偏好原始正文', confirmed: true })
    expect(created.status).toBe(201)
    const first = await created.json()
    expect(first).toMatchObject({
      version: 1,
      scope: 'configuration',
      source: { kind: 'user', session: 'a', title: '来源会话' },
    })
    const uri = '/' + first.id + '/edit'
    expect((await request('b', uri, { text: '未确认修改', expectedVersion: 1 })).status).toBe(400)
    expect(
      (await request('c', uri, { text: '跨 scope 修改', expectedVersion: 1, confirmed: true }))
        .status
    ).toBe(400)
    const updated = await request('b', uri, {
      text: '更新之后的中文正文',
      expectedVersion: 1,
      confirmed: true,
    })
    expect(updated.status).toBe(200)
    const second = await updated.json()
    expect(second).toMatchObject({
      id: first.id,
      version: 2,
      source: { session: 'a', title: '来源会话' },
      lastEdited: { session: 'b', title: '编辑会话' },
    })
    expect(
      (await request('b', uri, { text: '过期覆盖', expectedVersion: 1, confirmed: true })).status
    ).toBe(400)
    expect(() => editMemory(store, 'b', first.id, 'password: secret123', 2)).toThrow()
    saveMemory(store, 'a', '已存在记忆')
    expect(() => editMemory(store, 'b', first.id, '已存在记忆', 2)).toThrow()
    expect(listMemory(store, 'a', '原始正文')).toEqual([])
    expect(listMemory(store, 'b', '更新之后')).toEqual([second])
    expect(listMemory(store, 'c', '更新之后')).toEqual([])
    store.close()
    store = new AppStore(db)
    expect(listMemory(store, 'a', '更新之后')).toEqual([second])
    expect(deleteMemory(store, 'b', first.id)).toBe(true)
    expect(
      store.db.prepare('SELECT id FROM memory_metadata WHERE id=?').get(first.id)
    ).toBeUndefined()
  } finally {
    store.close()
    await rm(dir, { recursive: true, force: true })
  }
})

it('服务端按实际 Run/Job 状态筛选，审批不被历史吞没且不重放', async () => {
  const store = new AppStore()
  try {
    for (const id of ['approval', 'paused', 'failed-job', 'completed'])
      store.ensureSession(id, 'scope')
    const pending = store.start('approval', '审批真实任务')
    store.waiting(pending, pending.messages, [
      {
        id: 'approval-id',
        toolCallId: 'approval-call',
        tool: 'write',
        input: { token: 'not-visible' },
      },
    ])
    const paused = store.start('paused', '暂停任务')
    store.pause(paused)
    const running = store.start('failed-job', '失败命令任务')
    const job = store.createJob(running, 'check')
    store.finishJob(job, 'failed', { message: 'hidden-result' })
    store.pause(running)
    for (let i = 0; i < 105; i++) {
      const completed = store.start('completed', '完成' + i)
      store.complete(completed, completed.messages)
    }
    const app = new Hono()
    app.onError((_, c) => c.json({ error: 'invalid' }, 400))
    mountWorkbenchCenter(app, store, (id) => store.session(id))
    const get = async (q: string) =>
      (await (await app.request('/api/tasks?' + q)).json()) as ReturnType<typeof listTasks>
    const approvals = await get('status=approval&kind=run')
    expect(approvals).toEqual([
      expect.objectContaining({ id: pending.id, status: 'awaiting', pendingApprovals: 1 }),
    ])
    expect(await get('status=approval&kind=job')).toEqual([])
    expect(await get('status=attention&kind=job')).toEqual([
      expect.objectContaining({ id: job, status: 'failed' }),
    ])
    expect(await get('status=attention&kind=run')).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: paused.id, status: 'paused' })])
    )
    const finished = await get('status=finished&kind=run')
    expect(finished).toHaveLength(100)
    expect(finished.every((item) => item.status === 'completed')).toBe(true)
    expect(JSON.stringify(await get('status=all&kind=all'))).not.toMatch(
      /not-visible|hidden-result/
    )
    expect(store.state('approval').status).toBe('awaiting')
    expect(store.state('paused').status).toBe('paused')
    const pulse = (await (await app.request('/api/tasks/pulse')).json()) as ReturnType<
      typeof taskPulse
    >
    expect(pulse.items).toHaveLength(100)
    expect(pulse.truncated).toBe(true)
    expect(pulse.counts.approval).toBe(1)
    expect(pulse.items.find((item) => item.id === pending.id)).toMatchObject({
      kind: 'run',
      status: 'awaiting',
      pendingApprovals: 1,
    })
    expect(
      pulse.items.every((item) => !('session' in item) && !('title' in item) && !('output' in item))
    ).toBe(true)
    expect(JSON.stringify(pulse)).not.toMatch(/not-visible|hidden-result|审批真实任务|失败命令任务/)
    expect(store.state('approval').status).toBe('awaiting')
    expect((await app.request('/api/tasks?status=fiction')).status).toBe(400)
  } finally {
    store.close()
  }
})

it('全局采样实际事件时间、后台失败和断进程不改变原账本', () => {
  const store = new AppStore()
  try {
    store.ensureSession('pulse', 'scope')
    const run = store.start('pulse', '标题秘密')
    const job = store.createJob(run, '后台敏感名')
    store.complete(run, [...run.messages, { role: 'assistant', content: '敏感正文' }])
    const first = taskPulse(store)
    const completion = first.items.find((i) => i.id === run.id)!
    expect(completion.status).toBe('completed')
    expect(completion.transitionAt).toBeGreaterThan(0)
    store.finishJob(job, 'failed', { secret: 'output-secret' })
    const second = taskPulse(store)
    expect(second.items.find((i) => i.id === run.id)?.transitionAt).toBe(completion.transitionAt)
    expect(second.items.find((i) => i.id === job)).toMatchObject({ kind: 'job', status: 'failed' })
    expect(JSON.stringify(second)).not.toMatch(/秘密|敏感名|敏感正文|output-secret/)
    const next = store.start('pulse', '中断命令')
    const interrupted = store.createJob(next, 'dead')
    store.db.prepare('UPDATE background_jobs SET pid=? WHERE id=?').run(2147483647, interrupted)
    const before = store.db
      .prepare('SELECT status FROM background_jobs WHERE id=?')
      .get(interrupted)
    expect(taskPulse(store).items.find((i) => i.id === interrupted)?.status).toBe('interrupted')
    expect(
      store.db.prepare('SELECT status FROM background_jobs WHERE id=?').get(interrupted)
    ).toEqual(before)
  } finally {
    store.close()
  }
})
