/** 真实 fixture：每组10条原始 ModelMessage，包含附件、合并工具结果、Markdown 和定位文本。 */
import type { ModelMessage } from 'ai'
import { prepareUserContent } from '@agent-workbench/core/agent/attachments'
import type { AppStore } from '@agent-workbench/core/storage/index'
import { performance } from 'node:perf_hooks'

export async function historyFixture(count: number) {
  if (![100, 1000, 5000, 10000].includes(count)) throw Error('基准消息数量无效')
  const messages: ModelMessage[] = []
  for (let i = 0; i < count / 10; i++) {
    const id = 'call-' + i
    const text = '第 ' + i + ' 组可复现附件文本'
    messages.push(
      {
        role: 'user',
        content: await prepareUserContent(
          i === Math.floor(count / 20) ? '历史定位基准 ' + count + ' 目标' : '附件请求 ' + i,
          [{ name: 'note-' + i + '.txt', data: Buffer.from(text.repeat(10)).toString('base64') }],
          true
        ),
      },
      {
        role: 'assistant',
        content:
          '## Markdown 回答 ' + i + '\n- 项目 A\n- 项目 B\n\n```ts\nconst number = ' + i + '\n```',
      },
      { role: 'user', content: '工具请求 ' + i },
      {
        role: 'assistant',
        content: [
          {
            type: 'tool-call',
            toolCallId: id,
            toolName: 'read_file',
            input: { path: 'sample-' + i + '.txt' },
          },
        ],
      },
      {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolName: 'read_file',
            toolCallId: id,
            output: {
              type: 'text',
              value: ('第' + i + '组工具输出：').repeat(i % 5 === 0 ? 1000 : 100),
            },
          },
        ],
      },
      { role: 'assistant', content: '已经读取第 ' + i + ' 个结果。' },
      { role: 'user', content: '继续说明 ' + i },
      { role: 'assistant', content: '## 说明 ' + i + '\n具体内容与测试结果。' },
      { role: 'user', content: '最后总结 ' + i },
      { role: 'assistant', content: '历史标记 ' + i + ' 结束' }
    )
  }
  return {
    messages,
    title: 'History fixture ' + count,
    latest: '历史标记 ' + (count / 10 - 1) + ' 结束',
    query: '历史定位基准 ' + count + ' 目标',
  }
}
/** 不直接修改 SQLite JSON，走真实权威 Run 提交入口。 */
export function seedHistory(
  store: AppStore,
  session: string,
  fixture: Awaited<ReturnType<typeof historyFixture>>
) {
  const started = performance.now()
  const run = store.start(session, 'history synthetic fixture')
  store.complete(run, fixture.messages)
  store.updateSession(session, { title: fixture.title })
  return {
    writeMs: Math.round((performance.now() - started) * 100) / 100,
    rawBytes: Buffer.byteLength(JSON.stringify(fixture.messages)),
  }
}
