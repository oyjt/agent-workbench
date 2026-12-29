import { expect, it } from 'vitest'
import { Hono } from 'hono'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mountChat } from '../apps/server/src/chat.ts'
import { AppStore } from '@agent-workbench/core/storage/index'
import type { HistoryPage, Listing, Session } from '@agent-workbench/protocol/api'
import type { ModelMessage } from 'ai'
import { prepareUserContent } from '@agent-workbench/core/agent/attachments'
import { startWebModel } from './fixtures/web-model.ts'

it('实际 Hono 搜索返回服务端原文摘要、绑定旧页定位、归档隔离并排除隐藏语义', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'aw-session-search-'))
  const provider = await startWebModel()
  const previous = process.env
  process.env = {
    ...previous,
    AGENT_DATA_DIR: folder,
    AGENT_PROVIDER: 'compatible',
    AGENT_MODEL: 'search-mock',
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
  app.onError((error, c) => c.json({ error: error.message }, 400))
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
  const search = async (q: string, archived = false) =>
    (
      (await (
        await request('/api/sessions?q=' + encodeURIComponent(q) + (archived ? '&archived=1' : ''))
      ).json()) as Listing
    ).sessions
  try {
    web = await mountChat(app, store)
    const make = async () =>
      (await (await request('/api/sessions?view=page', {})).json()) as Session
    const source = await make(),
      other = await make(),
      titleOnly = await make()
    const raw: ModelMessage[] = [
      {
        role: 'user',
        content: await prepareUserContent(
          '😀K + [.*] K a\nb <script>文本</script> ' + '中文'.repeat(100),
          [
            {
              name: 'private-note.txt',
              data: Buffer.from('hidden-attachment-secret').toString('base64'),
            },
          ],
          true
        ),
      },
      { role: 'user', content: '[Workbench 当前运行上下文数据 hidden-context-secret]' },
      {
        role: 'assistant',
        content: [
          { type: 'reasoning', text: 'hidden-reasoning-secret' },
          {
            type: 'tool-call',
            toolCallId: 'secret-call',
            toolName: 'create_file',
            input: { path: 'hidden-tool-secret' },
          },
          { type: 'text', text: '第一正文' },
          { type: 'text', text: '第二正文 唯一定位词' },
        ],
      },
      {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: 'secret-call',
            toolName: 'create_file',
            output: { type: 'text', value: 'hidden-output-secret' },
          },
        ],
      },
      ...Array.from({ length: 110 }, (_, i): ModelMessage => ({
        role: i % 2 ? 'assistant' : 'user',
        content: '普通历史 ' + i,
      })),
    ]
    const write = (id: string, messages: ModelMessage[]) => {
      if (messages[0].role !== 'user') throw Error('fixture 必须以用户输入开始')
      const run = store.start(id, messages[0].content)
      store.complete(run, [...run.messages, ...messages.slice(1)])
    }
    write(source.id, raw)
    write(other.id, raw)
    store.updateSession(source.id, { title: '标题 [.*] 测试', pinned: true })
    store.updateSession(other.id, { title: '归档会话', archived: true })
    store.updateSession(titleOnly.id, { title: '标题 [.*] 仅标题' })
    const matches = await search('[.*]')
    expect(matches.map((s) => s.id)).toEqual([source.id, titleOnly.id])
    expect(matches[0].searchMatch?.titleRanges).toHaveLength(1)
    const snippet = matches[0].searchMatch?.message
    if (!snippet) throw Error('真实正文摘要缺失')
    expect(snippet.text).toContain('<script>文本</script>')
    expect(snippet.ranges).toEqual([{ start: 6, end: 10 }])
    expect(snippet.ranges.map((r) => snippet.text.slice(r.start, r.end))).toEqual(['[.*]'])
    expect(snippet.trailing).toBe(true)
    expect(matches[1].searchMatch?.message).toBeUndefined()
    const unicode = await search('k')
    expect(unicode).toHaveLength(1)
    expect(unicode[0].searchMatch?.message?.ranges).toEqual([
      { start: 2, end: 3 },
      { start: 11, end: 12 },
    ])
    const newline = await search('a\nb')
    expect(newline).toHaveLength(1)
    const newlineMatch = newline[0].searchMatch!.message!
    expect(newlineMatch.ranges.map((r) => newlineMatch.text.slice(r.start, r.end))).toEqual([
      'a\nb',
    ])
    expect(await search('^.*$')).toEqual([])
    expect((await search('[.*]', true)).map((s) => s.id)).toEqual([other.id])
    for (const secret of [
      'hidden-attachment-secret',
      'private-note.txt',
      'hidden-context-secret',
      'hidden-reasoning-secret',
      'hidden-tool-secret',
      'hidden-output-secret',
    ])
      expect(await search(secret)).toEqual([])
    const locate = async (id: string, locator: string) =>
      request('/api/sessions/' + id + '/history?locate=' + encodeURIComponent(locator))
    const detail = (await (await locate(source.id, snippet.locator)).json()) as HistoryPage
    expect(detail.start).toBe(0)
    expect(detail.matchIndex).toBe(0)
    expect(detail.entries[0].text).toBe(
      (raw[0].content as { type: 'text'; text: string }[])[0].text
    )
    const second = (await search('唯一定位词'))[0].searchMatch!.message!
    const secondDetail = (await (await locate(source.id, second.locator)).json()) as HistoryPage
    expect(secondDetail.entries[secondDetail.matchIndex! - secondDetail.start].text).toBe(
      '第二正文 唯一定位词'
    )
    expect((await locate(other.id, snippet.locator)).status).toBe(400)
    expect((await locate(source.id, snippet.locator.replace(/^0\./, '1.'))).status).toBe(400)
    const appended = store.start(source.id, '追加后仍定位')
    store.complete(appended, appended.messages)
    expect((await locate(source.id, snippet.locator)).ok).toBe(true)
    const active = store.start(source.id, '尚未提交对话搜索词')
    expect(await search('尚未提交对话搜索词')).toEqual([])
    store.pause(active)
    store.abandon(source.id)
    // 已提交权威历史不能被任意改写；篡改定位摘要模拟失效游标。
    const forged = snippet.locator.slice(0, -1) + (snippet.locator.endsWith('0') ? '1' : '0')
    expect((await locate(source.id, forged)).status).toBe(400)
    expect((await search('[.*]')).map((s) => s.id)).toEqual([source.id, titleOnly.id])
  } finally {
    await web?.close()
    if (!web) store.close()
    process.env = previous
    await provider.close()
    await rm(folder, { recursive: true, force: true })
  }
})

it('匹配上限作用于真实匹配而非最近 200 条，顺序和原始数据保持一致', () => {
  const store = new AppStore()
  try {
    store.importTranscript('old', 'scope', undefined, undefined, '老会话', [
      { role: 'user', content: '独特早期文本' },
    ])
    for (let i = 0; i < 205; i++) {
      store.importTranscript('recent-' + i, 'scope', undefined, undefined, '普通会话', [
        { role: 'user', content: '共同内容' },
      ])
      store.db
        .prepare('UPDATE sessions SET updated=? WHERE id=?')
        .run(Date.now() + i + 1, 'recent-' + i)
    }
    expect(store.listSessionOverview('scope', '独特早期文本').map((x) => x.id)).toEqual(['old'])
    const matches = store.listSessionOverview('scope', '共同内容')
    expect(matches).toHaveLength(200)
    expect(matches[0].id).toBe('recent-204')
    expect(store.history('old')).toEqual([{ role: 'user', content: '独特早期文本' }])
  } finally {
    store.close()
  }
})
