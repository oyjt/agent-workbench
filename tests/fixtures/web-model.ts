import { htmlArtifact, svgArtifact, jsArtifact, cssArtifact } from './static-artifacts.ts'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { createHash } from 'node:crypto'
export const fixtureText = 'version=1\n'
const fixtureHash = createHash('sha256').update(fixtureText).digest('hex')
export async function startWebModel() {
  let requests = 0,
    lastMessages: unknown[] = [],
    lastBody: Record<string, unknown> = {}
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST') {
      res.writeHead(404).end()
      return
    }
    const buffers: Buffer[] = []
    for await (const part of req) buffers.push(Buffer.from(part))
    const body = JSON.parse(Buffer.concat(buffers).toString())
    // 模拟 Responses 协议的原生来源；仅在真正收到官方 web_search 工具时返回引用。
    if (req.url?.endsWith('/responses')) {
      const searched = body.tools?.some((t: { type?: string }) => t.type === 'web_search')
      const text = searched
        ? '第一项事实。第二项事实。[未知链接](https://example.com/not-a-source)'
        : '原生搜索未启用'
      const citations = searched
        ? [
            {
              type: 'url_citation',
              start_index: 0,
              end_index: 5,
              url: 'https://example.com/source',
              title: 'E2E 来源',
            },
            {
              type: 'url_citation',
              start_index: 6,
              end_index: 11,
              url: 'https://example.com/another',
              title: '第二来源',
            },
          ]
        : []
      const response = {
        id: 'resp_fixture',
        model: 'gpt-5',
        created_at: 1,
        status: 'completed',
        output: [],
        usage: {
          input_tokens: 10,
          input_tokens_details: { cached_tokens: 0 },
          output_tokens: 20,
          output_tokens_details: { reasoning_tokens: 0 },
        },
      }
      const item = {
        type: 'message',
        id: 'msg_fixture',
        role: 'assistant',
        content: [{ type: 'output_text', text, annotations: citations }],
      }
      if (!body.stream) {
        res
          .writeHead(200, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ ...response, output: [item] }))
        return
      }
      const index = { item_id: 'msg_fixture', output_index: 0, content_index: 0 }
      const events = [
        { type: 'response.created', response: { ...response, status: 'in_progress', usage: null } },
        { type: 'response.output_item.added', output_index: 0, item: { ...item, content: [] } },
        {
          type: 'response.content_part.added',
          ...index,
          part: { type: 'output_text', text: '', annotations: [] },
        },
        { type: 'response.output_text.delta', ...index, delta: text },
        ...citations.map((annotation, annotation_index) => ({
          type: 'response.output_text.annotation.added',
          ...index,
          annotation_index,
          annotation,
        })),
        { type: 'response.output_text.done', ...index, text },
        { type: 'response.output_item.done', output_index: 0, item },
        { type: 'response.completed', response: { ...response, output: [item] } },
      ]
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      for (const [sequence_number, event] of events.entries())
        res.write('data: ' + JSON.stringify({ ...event, sequence_number }) + '\n\n')
      res.end('data: [DONE]\n\n')
      return
    }
    requests++
    lastMessages = body.messages
    lastBody = body
    const last = body.messages.at(-1)
    const refusesUsage = last?.role === 'user' && String(last.content).includes('拒绝流式用量参数')
    if (refusesUsage && body.stream_options?.include_usage === true) {
      res.writeHead(400, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          error: { message: 'Unsupported stream_options', type: 'invalid_request_error' },
        })
      )
      return
    }
    if (last?.role === 'user' && String(last.content).includes('恢复配额测试')) {
      // 即使明确允许立即重试，也不能重复硬配额拒绝。
      res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '0' }).end(
        JSON.stringify({
          error: {
            message: 'fixture provider detail PRIVATE_QUOTA_MARKER',
            type: 'insufficient_quota',
            code: 'insufficient_quota',
          },
        })
      )
      return
    }
    if (last?.role === 'user' && String(last.content).includes('恢复限流测试')) {
      res
        .writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '60' })
        .end(JSON.stringify({ error: { message: 'fixture rate limit', type: 'rate_limit' } }))
      return
    }
    if (
      !body.stream &&
      body.tools?.some(
        (t: { function?: { name?: string } }) => t.function?.name === 'diagnostic_echo'
      )
    ) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          id: 'diagnostic',
          object: 'chat.completion',
          created: 1,
          model: 'mock',
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [
                  {
                    id: 'probe',
                    type: 'function',
                    function: { name: 'diagnostic_echo', arguments: '{"code":"awb-check"}' },
                  },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
          usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
        })
      )
      return
    }
    if (last?.role === 'user' && String(last.content).includes('并发请求'))
      await new Promise((r) => setTimeout(r, 600))
    if (last?.role === 'user' && String(last.content).includes('停止测试'))
      await new Promise((r) => setTimeout(r, 6000))
    if (last?.role === 'user' && String(last.content).includes('队列慢请求'))
      await new Promise((r) => setTimeout(r, String(last.content).includes('引用') ? 5000 : 2200))
    const wantsFetch =
      last?.role === 'user' &&
      String(last.content).includes('网页读取失败测试') &&
      body.tools?.some((t: { function?: { name?: string } }) => t.function?.name === 'web_fetch')
    const wantsQuestion = last?.role === 'user' && String(last.content).includes('需要我选择')
    const wantsJob = last?.role === 'user' && String(last.content).includes('后台检查')
    const latestUser = body.messages.findLast(
      (message: { role: string }) => message.role === 'user'
    )
    const documentPrompt = String(latestUser?.content)
    const wantsDocumentSkill = last?.role === 'user' && documentPrompt.includes('生成真实文档')
    const wantsDocument =
      last?.role === 'tool' &&
      documentPrompt.includes('生成真实文档') &&
      String(last.content).includes('# 文件生成')
    const documentInput = documentPrompt.includes('文档PDF')
      ? {
          format: 'pdf',
          name: 'Delivery.pdf',
          title: 'Delivery report',
          paragraphs: ['Checked 12 tasks.', 'All accepted.'],
        }
      : documentPrompt.includes('文档DOCX')
        ? {
            format: 'docx',
            name: '交付报告.docx',
            title: '研发交付报告',
            paragraphs: ['功能已验证。'],
          }
        : {
            format: 'xlsx',
            name: '任务清单.xlsx',
            sheet: '交付清单',
            rows: [
              ['任务', '数量'],
              ['测试', 12],
              ['=1+1', true],
            ],
          }
    const wantsArtifact = last?.role === 'user' && String(last.content).includes('生成文本产物')
    const artifactPrompt = String(last?.content)
    const artifactFixture = artifactPrompt.includes('产物HTML')
      ? htmlArtifact
      : artifactPrompt.includes('产物SVG')
        ? svgArtifact
        : artifactPrompt.includes('产物JS') && !artifactPrompt.includes('产物JSON')
          ? jsArtifact
          : artifactPrompt.includes('产物CSS')
            ? cssArtifact
            : artifactPrompt.includes('产物JSON')
              ? { name: '数据.json', content: '{"name":"交付","count":2}' }
              : artifactPrompt.includes('产物CSV')
                ? {
                    name: '清单.csv',
                    content:
                      '名称,数量,备注\r\n"项目,一",2,"多行\n备注"\r\n=1+1,3,"<img src=""https://evil.example/csv.png"">"',
                  }
                : artifactPrompt.includes('产物代码')
                  ? { name: '示例.ts', content: 'const result = "交付完成";\nconsole.log(result);' }
                  : artifactPrompt.includes('产物无效')
                    ? { name: '无效.json', content: '{"name":' }
                    : {
                        name: '交付.md',
                        content:
                          '# 交付报告\n<img src="https://evil.example/forbidden.png" onerror="alert(1)">\n\n[外部链接](https://evil.example/link)\n\n![外部图片](https://evil.example/image.png)',
                      }
    // 真实引用更新验收：模型先看到历史快照，再实际读取当前产物，最后提议 CAS 更新。
    const userText =
      typeof latestUser?.content === 'string'
        ? latestUser.content
        : Array.isArray(latestUser?.content)
          ? latestUser.content.map((part: { text?: string }) => part.text ?? '').join('\n')
          : ''
    const webUpdate = userText.includes('网页产物更新验收')
    const referencedId = userText.match(
      /(?:产物引用更新验收|网页产物更新验收) ([a-f0-9-]{36})/
    )?.[1]
    const wantsArtifactReadForUpdate =
      last?.role === 'user' &&
      !!referencedId &&
      (webUpdate ||
        (userText.includes('artifactReference') &&
          userText.includes('# 交付报告') &&
          userText.includes('"version":1')))
    const called =
      last?.role === 'tool'
        ? body.messages.findLast(
            (message: {
              role: string
              tool_calls?: { id: string; function?: { name?: string } }[]
            }) =>
              message.role === 'assistant' &&
              message.tool_calls?.some(
                (item) => item.id === last.tool_call_id && item.function?.name === 'artifact_read'
              )
          )
        : undefined
    let currentArtifact: { id: string; version: number } | undefined
    if (referencedId && called) {
      try {
        const result = JSON.parse(
          typeof last.content === 'string' ? last.content : last.content[0]?.text
        )
        if (
          result.ok &&
          result.artifact?.id === referencedId &&
          Number.isInteger(result.artifact.version)
        )
          currentArtifact = result.artifact
      } catch {
        /* malformed fixture tool response does not trigger update */
      }
    }
    const wantsArtifactUpdate = !!currentArtifact
    const wantsProjectTest =
      last?.role === 'user' &&
      String(last.content).includes('执行真实项目测试') &&
      body.tools?.some(
        (t: { function?: { name?: string } }) => t.function?.name === 'project_command'
      )
    // 真实计划先登记待检查事项；只在实际 update_plan 工具返回后提交终态。
    const previousPlan =
      last?.role === 'tool'
        ? body.messages.findLast(
            (message: {
              role: string
              tool_calls?: { id: string; function?: { name?: string; arguments?: string } }[]
            }) =>
              message.role === 'assistant' &&
              message.tool_calls?.some(
                (item) => item.id === last.tool_call_id && item.function?.name === 'update_plan'
              )
          )
        : undefined
    const previousPlanCall = previousPlan?.tool_calls?.find(
      (item: { id: string }) => item.id === last.tool_call_id
    )
    const finishesPlan =
      typeof previousPlanCall?.function?.arguments === 'string' &&
      previousPlanCall.function.arguments.includes('"status":"pending"')
    const wantsPlan =
      finishesPlan || (last?.role === 'user' && String(last.content).includes('执行计划'))
    const wantsCreateFile = last?.role === 'user' && String(last.content).includes('真实变更测试')
    const wantsHistoryRead =
      last?.role === 'user' &&
      String(last.content).includes('历史延迟读取测试') &&
      body.tools?.some((t: { function?: { name?: string } }) => t.function?.name === 'read_file')
    const wantsTool =
      last?.role === 'user' &&
      String(last.content).includes('工具') &&
      body.tools?.some((t: { function?: { name?: string } }) => t.function?.name === 'replace_text')
    const call = {
      index: 0,
      id: 'tool_' + requests,
      type: 'function',
      function: {
        name: wantsProjectTest
          ? 'project_command'
          : wantsDocumentSkill
            ? 'load_skill'
            : wantsDocument
              ? 'artifact_generate_document'
              : wantsHistoryRead
                ? 'read_file'
                : wantsFetch
                  ? 'web_fetch'
                  : wantsQuestion
                    ? 'ask_user'
                    : wantsJob
                      ? 'start_job'
                      : wantsPlan
                        ? 'update_plan'
                        : wantsArtifactReadForUpdate
                          ? 'artifact_read'
                          : wantsArtifactUpdate
                            ? 'artifact_update'
                            : wantsArtifact
                              ? 'artifact_create'
                              : wantsCreateFile
                                ? 'create_file'
                                : 'replace_text',
        arguments: JSON.stringify(
          wantsProjectTest
            ? { name: 'test' }
            : wantsDocumentSkill
              ? { name: 'document-generation' }
              : wantsDocument
                ? documentInput
                : wantsHistoryRead
                  ? { path: 'history-large.txt' }
                  : wantsFetch
                    ? { url: 'http://127.0.0.1/fetch-test' }
                    : wantsQuestion
                      ? {
                          question: '请选择实施方案',
                          options: ['方案 A', '方案 B'],
                          allowCustom: false,
                        }
                      : wantsJob
                        ? { name: 'check' }
                        : wantsPlan
                          ? {
                              items: [
                                { id: 'read', title: '阅读需求', status: 'succeeded' },
                                {
                                  id: 'verify',
                                  title: '检查结果',
                                  status: finishesPlan ? 'succeeded' : 'pending',
                                },
                              ],
                              ...(!finishesPlan && String(last?.content).includes('验收执行计划')
                                ? {
                                    acceptance: [
                                      {
                                        id: 'physical',
                                        title: '样例文件真实存在',
                                        kind: 'file_exists',
                                        path: 'sample.txt',
                                      },
                                    ],
                                    verify: ['physical'],
                                  }
                                : {}),
                            }
                          : wantsArtifactReadForUpdate
                            ? { id: referencedId }
                            : wantsArtifactUpdate
                              ? {
                                  id: currentArtifact!.id,
                                  expectedVersion: currentArtifact!.version,
                                  content: webUpdate
                                    ? '<h1>网页更新第二版</h1><script>fetch("https://artifact-probe.example/update")</script>'
                                    : '# 经人工审批的更新',
                                }
                              : wantsArtifact
                                ? artifactFixture
                                : wantsCreateFile
                                  ? {
                                      path: 'file-diff-fixture-' + requests + '.txt',
                                      text: 'first line\nsecond line\n',
                                    }
                                  : {
                                      path: 'sample.txt',
                                      expectedSha: fixtureHash,
                                      oldText: 'version=1',
                                      newText: 'version=2',
                                    }
        ),
      },
    }
    const wantsMarkdown = last?.role === 'user' && String(last.content).includes('展示 Markdown')
    const wantsReasoning = last?.role === 'user' && String(last.content).includes('思考测试')
    const wantsTruncated =
      (last?.role === 'user' && String(last.content).includes('截断测试')) ||
      (last?.role === 'tool' &&
        body.messages.some(
          (m: { role: string; content: unknown }) =>
            m.role === 'user' && String(m.content).includes('工具截断测试')
        ))
    const continuationMarkers = body.messages.filter(
      (m: { role: string; content: unknown }) =>
        m.role === 'user' && String(m.content).includes('[Workbench 续写]')
    ).length
    const triple = body.messages.some(
      (m: { role: string; content: unknown }) =>
        m.role === 'user' && String(m.content).includes('连续三次输出上限')
    )
    const partial = body.messages.some(
      (m: { role: string; content: unknown }) =>
        m.role === 'user' && /参数截断(?:无效|合法|审批)/.test(String(m.content))
    )
    const partialMalformed = body.messages.some(
      (m: { role: string; content: unknown }) =>
        m.role === 'user' && String(m.content).includes('参数截断无效')
    )
    const partialTool = last?.role === 'user' && partial
    const partialCall = {
      index: 0,
      id: 'partial_' + requests,
      type: 'function',
      function: {
        name: 'current_time',
        arguments: continuationMarkers || !partialMalformed ? '{"label":"fixture"}' : '{"label":',
      },
    }
    const wantsContinuation =
      last?.role === 'user' && String(last.content).includes('[Workbench 续写]')
    if (
      wantsContinuation &&
      body.messages.some(
        (message: { role: string; content: unknown }) =>
          message.role === 'user' && String(message.content).includes('截断测试 慢续接')
      )
    )
      await new Promise<void>((resolve) => {
        const mobileStop = body.messages.some(
          (m: { role: string; content: unknown }) =>
            m.role === 'user' && String(m.content).includes('移动停止')
        )
        const timer = setTimeout(resolve, mobileStop ? 10000 : 1600)
        res.once('close', () => {
          clearTimeout(timer)
          resolve()
        })
      })
    if (res.destroyed) return
    const wantsVersion = last?.role === 'user' && String(last.content).includes('回答版本测试')

    const actualDeliveryUser = body.messages.findLast(
      (m: { role: string; content: unknown }) =>
        m.role === 'user' &&
        !String(m.content).startsWith('[Workbench 续写]') &&
        !String(m.content).startsWith('[Workbench 当前运行上下文数据')
    )
    const deliveryOriginal =
      actualDeliveryUser && String(actualDeliveryUser.content).includes('实现一个小米汽车展示网页')
        ? actualDeliveryUser
        : undefined
    const repairing = last?.role === 'user' && String(last.content).includes('上一次模型结束')
    const deliveryFailure =
      !!deliveryOriginal && String(deliveryOriginal.content).includes('补救失败')
    const invalidDelivery =
      !!deliveryOriginal && String(deliveryOriginal.content).includes('直接无效网页')
    const deliver =
      !!deliveryOriginal &&
      (repairing || (invalidDelivery && last?.role === 'user')) &&
      !deliveryFailure &&
      body.tools?.some(
        (t: { function?: { name?: string } }) => t.function?.name === 'artifact_create'
      )
    const deliveryCall = {
      index: 0,
      id: 'delivery_' + requests,
      type: 'function',
      function: {
        name: 'artifact_create',
        arguments: JSON.stringify({
          name: 'xiaomi-demo.html',
          content: invalidDelivery
            ? String(deliveryOriginal?.content).includes('空白引用')
              ? '<html><head><link rel="stylesheet" href="demo.css"></head><body><main><h1>小米汽车展示</h1></main></body></html>'
              : '<html><body><script>/* only synthetic script, no page */</script></body></html>'
            : '<!doctype html><html><body><main><h1>小米汽车展示</h1><p>合成测试内容，不代表实际车型参数。</p></main></body></html>',
        }),
      },
    }
    const failedFetch =
      last?.role === 'tool' &&
      body.messages.some(
        (m: { role: string; content: unknown }) =>
          m.role === 'user' && String(m.content).includes('网页读取失败测试')
      )
    const text = deliveryOriginal
      ? last?.role === 'tool'
        ? String(deliveryOriginal.content).includes('无文字交付')
          ? ''
          : '已交付展示网页。'
        : String(deliveryOriginal.content).includes('无文字交付')
          ? ''
          : '我将为您制作一个小米汽车展示网页。'
      : triple
        ? '正文片段 ' + (continuationMarkers + 1)
        : failedFetch
          ? '网页读取失败，未获得正文。'
          : wantsContinuation
            ? '后半部分已继续'
            : wantsTruncated
              ? '前半部分'
              : last?.role === 'user' && String(last.content).includes('确定性短窗测试')
                ? '合成短窗回答 ' + requests + '：' + '长'.repeat(1800)
                : last?.role === 'user' && String(last.content).includes('确定性长回答测试')
                  ? '合成长回答 ' + requests + '：' + '长'.repeat(7900)
                  : wantsVersion
                    ? '回答版本 ' + requests
                    : wantsMarkdown
                      ? [
                          '## Markdown 验证',
                          '**重点文字** 与中文。',
                          '',
                          '- 第一项真实增量',
                          '- 第二项真实增量',
                          '',
                          '| 项目 | 状态 |',
                          '| --- | --- |',
                          '| 渲染 | 完成 |',
                          '',
                          '`inline`',
                          '',
                          '```typescript',
                          'const result = 42',
                          '```',
                          '',
                          '$x^2+y^2$',
                          '',
                          '```mermaid',
                          'graph TD',
                          'A[开始] --> B[完成]',
                          '```',
                          '',
                          '![远程图片](https://evil.example/pixel.png)',
                          '<img src="https://evil.example/raw.png" onerror="alert(1)">',
                        ].join('\n')
                      : last?.role === 'tool' && String(last.content).includes('方案 B')
                        ? '已选择：方案 B'
                        : '任务完成：已处理'
    if (body.stream) {
      const stagedFlow = last?.role === 'user' && String(last.content).includes('流式阶段验证')
      if (stagedFlow) await delay(1200)
      if (res.destroyed) return
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      const fragmented = last?.role === 'user' && String(last.content).includes('参数分片验证')
      const reasoningOnly = last?.role === 'user' && String(last.content).includes('仅推理验证')
      const emptyOutput = last?.role === 'user' && String(last.content).includes('空输出验证')
      const whitespaceOutput =
        last?.role === 'user' && String(last.content).includes('空白输出验证')
      const rounds =
        emptyOutput || whitespaceOutput
          ? [
              [{ role: 'assistant' }, null],
              ...(whitespaceOutput ? [[{ content: '  \n' }, null]] : []),
              [{}, 'stop'],
            ]
          : deliver
            ? [
                [{ role: 'assistant' }, null],
                [{ tool_calls: [deliveryCall] }, null],
                [{}, 'tool_calls'],
              ]
            : deliveryOriginal
              ? [
                  [{ role: 'assistant' }, null],
                  [{ content: text }, null],
                  [{}, 'stop'],
                ]
              : stagedFlow
                ? [
                    [{ role: 'assistant' }, null],
                    [{ reasoning_content: '实际阶段推理' }, null],
                    [{ content: '首段正文已到达' }, null],
                    [
                      {
                        tool_calls: [
                          {
                            index: 0,
                            id: 'progress_' + requests,
                            type: 'function',
                            function: { name: 'project_command', arguments: '{"name":"progress_' },
                          },
                        ],
                      },
                      null,
                    ],
                    [{ tool_calls: [{ index: 0, function: { arguments: 'probe"}' } }] }, null],
                    [{}, 'tool_calls'],
                  ]
                : fragmented
                  ? [
                      [{ role: 'assistant' }, null],
                      [
                        {
                          tool_calls: [
                            {
                              index: 0,
                              id: 'fragment_' + requests,
                              type: 'function',
                              function: { name: 'current_time', arguments: '{"label":' },
                            },
                          ],
                        },
                        null,
                      ],
                      [
                        {
                          tool_calls: [
                            { index: 0, function: { arguments: '"fixture-fragment"}' } },
                          ],
                        },
                        null,
                      ],
                      [{}, 'tool_calls'],
                    ]
                  : reasoningOnly
                    ? [
                        [{ role: 'assistant' }, null],
                        [{ reasoning_content: '实际可见推理' }, null],
                        [{}, 'stop'],
                      ]
                    : partialTool
                      ? [
                          [{ role: 'assistant' }, null],
                          [{ tool_calls: [partialCall] }, null],
                          [{}, continuationMarkers ? 'tool_calls' : 'length'],
                        ]
                      : wantsProjectTest ||
                          wantsDocumentSkill ||
                          wantsDocument ||
                          wantsHistoryRead ||
                          wantsFetch ||
                          wantsTool ||
                          wantsPlan ||
                          wantsJob ||
                          wantsQuestion ||
                          wantsArtifact ||
                          wantsArtifactReadForUpdate ||
                          wantsArtifactUpdate ||
                          wantsCreateFile
                        ? [
                            [{ role: 'assistant' }, null],
                            [{ tool_calls: [call] }, null],
                            [{}, 'tool_calls'],
                          ]
                        : [
                            [{ role: 'assistant' }, null],
                            ...(wantsReasoning && body.thinking?.type === 'enabled'
                              ? [[{ reasoning_content: '实际 SDK 推理输出' }, null]]
                              : []),
                            ...text.split(/(?<=\n)/).map((content) => [{ content }, null]),
                            [
                              {},
                              wantsTruncated || (triple && continuationMarkers < 3)
                                ? 'length'
                                : 'stop',
                            ],
                          ]
      for (const [delta, finish] of rounds) {
        if (stagedFlow) await delay(900)
        else if (fragmented || reasoningOnly) await delay(35)
        if (res.destroyed) return
        res.write(
          'data: ' +
            JSON.stringify({
              id: 'mock',
              object: 'chat.completion.chunk',
              created: 1,
              model: 'mock',
              choices: [{ index: 0, delta, finish_reason: finish }],
            }) +
            '\n\n'
        )
        // 真实 SSE 暂停在尚未闭合的代码围栏；浏览器必须展示真实部分输出而非最终快照。
        if (
          wantsMarkdown &&
          delta &&
          typeof delta === 'object' &&
          'content' in delta &&
          String(delta.content).includes('const result = 42')
        )
          await delay(1500)
      }
      if (
        body.stream_options?.include_usage === true &&
        !String(last?.content).includes('不返回流式用量')
      )
        res.write(
          'data: ' +
            JSON.stringify({
              id: 'mock',
              object: 'chat.completion.chunk',
              created: 1,
              model: 'mock',
              choices: [],
              usage: {
                prompt_tokens: 100,
                ...(!String(last?.content).includes('仅报告输入用量')
                  ? { completion_tokens: 20, total_tokens: 120 }
                  : {}),
                prompt_tokens_details: { cached_tokens: 60 },
                completion_tokens_details: { reasoning_tokens: 5 },
              },
            }) +
            '\n\n'
        )
      res.end('data: [DONE]\n\n')
    } else {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          id: 'mock',
          object: 'chat.completion',
          created: 1,
          model: 'mock',
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: body.tools?.length ? text : JSON.stringify({ steps: ['完成任务'] }),
              },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        })
      )
    }
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    url: 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/v1',
    messages: () => lastMessages,
    requestCount: () => requests,
    body: () => lastBody,
    async close() {
      server.closeAllConnections()
      await new Promise<void>((r) => server.close(() => r()))
    },
  }
}
