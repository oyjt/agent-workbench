import { expect, it } from 'vitest'
import { Hono } from 'hono'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mountChat } from '../apps/server/src/chat.ts'
import { AppStore } from '@agent-workbench/core/storage/index'
import type { HistoryPage, Session } from '@agent-workbench/protocol/api'
import type { ModelMessage } from 'ai'
import { prepareUserContent } from '@agent-workbench/core/agent/attachments'
import { startWebModel } from './fixtures/web-model.ts'

it('分页读取、追加稳定游标、跨会话拒绝与原始权威历史不变', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'aw-history-'))
  const provider = await startWebModel()
  const previous = process.env
  process.env = {
    ...previous,
    AGENT_DATA_DIR: folder,
    AGENT_PROVIDER: 'compatible',
    AGENT_MODEL: 'history-mock',
    AGENT_BASE_URL: provider.url,
    AGENT_API_KEY: 'MOCK_ONLY',
    AGENT_PROFILES_FILE: '',
    AGENT_WORKSPACES_FILE: '',
    AGENT_WORKSPACE: '',
    AGENT_WORKSPACE_MODE: 'off',
    AGENT_PERMISSIONS: '',
    AGENT_WORKSPACE_COMMANDS: '',
    AGENT_TRUST_WORKSPACE_COMMANDS: '',
    AGENT_SKILLS_DIR: '',
    AGENT_MCP_CONFIG: '',
    AGENT_SEARCH_PROVIDER: 'none',
  }
  const store = new AppStore(),
    app = new Hono()
  app.onError((err, c) => c.json({ error: err.message }, 400))
  let web: Awaited<ReturnType<typeof mountChat>> | undefined
  const request = (url: string, body?: unknown) =>
    app.request(
      url,
      body === undefined
        ? {}
        : {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          }
    )
  try {
    web = await mountChat(app, store)
    const make = async () =>
      (await (await request('/api/sessions?view=page', {})).json()) as Session
    const session = await make(),
      other = await make(),
      url = '/api/sessions/' + session.id
    const raw: ModelMessage[] = [
      {
        role: 'user',
        content: await prepareUserContent(
          '首条唯一关键词',
          [{ name: 'old.txt', data: Buffer.from('旧附件').toString('base64') }],
          true
        ),
      },
      {
        role: 'assistant',
        content: [
          {
            type: 'tool-call',
            toolCallId: 'first-call',
            toolName: 'read_file',
            input: { path: 'file.txt' },
          },
        ],
      },
      {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: 'first-call',
            toolName: 'read_file',
            output: { type: 'text', value: '大结果'.repeat(4000) },
          },
        ],
      },
      { role: 'assistant', content: '工具已结束' },
      { role: 'user', content: '历史写入审计' },
      {
        role: 'assistant',
        content: [
          {
            type: 'tool-call',
            toolCallId: 'unverified',
            toolName: 'create_file',
            input: { path: '.env', text: 'SENSITIVE_UNVERIFIED' },
          },
        ],
      },
      {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: 'unverified',
            toolName: 'create_file',
            output: { type: 'execution-denied', reason: '拒绝' },
          },
        ],
      },
      ...Array.from({ length: 110 }, (_, i): ModelMessage => ({
        role: i % 2 ? 'assistant' : 'user',
        content: '唯一消息 ' + i,
      })),
    ]
    const initial = raw[0]
    if (initial.role !== 'user') throw Error('fixture 必须以用户输入开始')
    const seed = (id: string) => {
      const run = store.start(id, initial.content)
      store.complete(run, [...run.messages, ...raw.slice(1)])
    }
    seed(session.id)
    seed(other.id)
    const get = async <T>(suffix: string) => (await (await request(url + suffix)).json()) as T
    const latest = await get<Session>('?view=page')
    expect(latest.history).toHaveLength(50)
    expect(latest.historyPage?.hasAttachments).toBe(true)
    expect(latest.historyPage?.total).toBe(115)
    expect(store.history(session.id)).toEqual(raw)
    const before = latest.historyPage!.previous!
    const earlier = await get<HistoryPage>('/history?before=' + before)
    expect(earlier.end).toBe(latest.historyPage!.start)
    expect(earlier.entries).toHaveLength(50)
    const first = await get<HistoryPage>('/history?before=' + earlier.previous)
    expect(first.start).toBe(0)
    expect(first.entries.find((e) => e.callId === 'first-call')?.output).toBeUndefined()
    const ref = first.entries.find((e) => e.callId === 'first-call')!.outputRef!
    expect(first.entries.find((e) => e.callId === 'unverified')?.input).toBeUndefined()
    expect(JSON.stringify(first)).not.toContain('SENSITIVE_UNVERIFIED')
    expect((await get<{ output: unknown }>('/history-output?ref=' + ref)).output).toEqual({
      type: 'text',
      value: '大结果'.repeat(4000),
    })
    expect((await request('/api/sessions/' + other.id + '/history-output?ref=' + ref)).status).toBe(
      400
    )
    expect((await request('/api/sessions/' + other.id + '/history?before=' + before)).status).toBe(
      400
    )
    const attachments = await get<{ name: string }[]>('/history-attachments')
    expect(attachments.map((a) => a.name)).toEqual(['old.txt'])
    const match = await get<HistoryPage>('/history?q=' + encodeURIComponent('首条唯一关键词'))
    expect(match.matchIndex).toBe(0)
    expect(match.entries[0].text).toBe('首条唯一关键词')
    const full = await get<Session>('')
    expect(full.history).toHaveLength(115)
    // 追加不改变已提交前缀位置；游标范围和工具结果保持稳定。
    const appended = store.start(session.id, '并发追加')
    store.complete(appended, appended.messages)
    expect((await get<HistoryPage>('/history?before=' + before)).entries).toEqual(earlier.entries)
    expect((await get<HistoryPage>('/history?after=' + earlier.next)).entries.at(-1)?.text).toBe(
      '唯一消息 109'
    )
    expect((await get<Session>('?view=page')).history.at(-1)?.text).toBe('并发追加')
    expect(store.history(session.id)).toHaveLength(raw.length + 1)
    const forked = await request(url + '/fork?view=page', {})
    expect(forked.ok).toBe(true)
    const branch = (await forked.json()) as { session: Session }
    const inherited = (await (
      await request(
        '/api/sessions/' + branch.session.id + '/history?q=' + encodeURIComponent('历史写入审计')
      )
    ).json()) as HistoryPage
    expect(inherited.entries.find((e) => e.callId === 'unverified')?.input).toBeUndefined()
    expect(JSON.stringify(inherited)).not.toContain('SENSITIVE_UNVERIFIED')
  } finally {
    await web?.close()
    if (!web) store.close()
    process.env = previous
    await provider.close()
    await rm(folder, { recursive: true, force: true })
  }
})
