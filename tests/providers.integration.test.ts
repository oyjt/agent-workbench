import { expect, it } from 'vitest'
import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { generateText, streamText, tool } from 'ai'
import { z } from 'zod'
import { AppStore } from '@agent-workbench/core/storage/index'
import { streamChat } from '@agent-workbench/core/agent/chat'
import { createAgent } from '@agent-workbench/core/agent/index'
import { createModel } from '@agent-workbench/core/providers/index'
it('实际本地 HTTP：OpenAI Chat、Anthropic Messages、兼容 Base URL 与流式输出，不经 Gateway', async () => {
  const requests: { path: string; key: string | undefined; maxTokens?: number }[] = []
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(Buffer.from(c))
    const body = JSON.parse(Buffer.concat(chunks).toString())
    requests.push({
      path: req.url!,
      maxTokens: body.max_tokens,
      key: req.headers.authorization ?? String(req.headers['x-api-key']),
    })
    if (req.url?.endsWith('/messages')) {
      res.setHeader('Content-Type', 'application/json')
      res.end(
        JSON.stringify({
          id: 'msg_test',
          type: 'message',
          role: 'assistant',
          model: 'mock',
          content: [{ type: 'text', text: 'Anthropic OK' }],
          stop_reason: 'end_turn',
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        })
      )
    } else if (body.stream) {
      res.setHeader('Content-Type', 'text/event-stream')
      for (const [delta, finish] of [
        [{ role: 'assistant' }, null],
        [{ content: '流式 OK' }, null],
        [{}, 'stop'],
      ]) {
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
      }
      res.end('data: [DONE]\n\n')
    } else {
      res.setHeader('Content-Type', 'application/json')
      res.end(
        JSON.stringify({
          id: 'mock',
          object: 'chat.completion',
          created: 1,
          model: 'mock',
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: 'OpenAI OK' },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        })
      )
    }
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`
  try {
    expect(
      (
        await generateText({
          model: createModel({ provider: 'openai', baseURL: url, apiKey: 'dummy', model: 'mock' }),
          prompt: 'hi',
          maxRetries: 0,
        })
      ).text
    ).toBe('OpenAI OK')
    expect(
      (
        await generateText({
          model: createModel({
            provider: 'anthropic',
            baseURL: url,
            apiKey: 'dummy',
            model: 'mock',
          }),
          prompt: 'hi',
          maxRetries: 0,
        })
      ).text
    ).toBe('Anthropic OK')
    const model = createModel({
      provider: 'compatible',
      baseURL: url,
      apiKey: 'dummy',
      model: 'mock',
    })
    expect(await streamText({ model, prompt: 'hi', maxRetries: 0 }).text).toBe('流式 OK')
    await createAgent(model, {}, { env: {} }).generate({ prompt: 'hi' })
    await createAgent(model, {}, { maxOutputTokens: 65536 }).generate({ prompt: 'hi' })
    await createAgent(model, {}, { maxOutputTokens: null }).generate({ prompt: 'hi' })
    expect(requests.slice(-3).map((r) => r.maxTokens)).toEqual([32768, 65536, undefined])
    expect(requests.map((r) => r.path)).toEqual([
      '/v1/chat/completions',
      '/v1/messages',
      '/v1/chat/completions',
      '/v1/chat/completions',
      '/v1/chat/completions',
      '/v1/chat/completions',
    ])
    expect(requests.every((r) => r.key?.includes('dummy'))).toBe(true)
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

// 原始协议帧由本地 HTTP 提供，SDK 解析、实际 Agent 与 SQLite 处理；不是模拟 SDK 回调。
it('实际 Google 与 Responses SSE：工具身份和推理保留，截断参数/失败终态不执行', async () => {
  for (const kind of [
    'google',
    'google-partial',
    'google-contradictory',
    'google-contradictory-length',
    'google-contradictory-resume',
    'google-zero',
    'google-total-proven',
    'responses',
    'responses-failed',
  ] as const) {
    const requests: Record<string, unknown>[] = []
    const google = kind.startsWith('google')
    const callId = google ? 'call_google_fixture' : 'call_opaque_fixture'
    const server = createServer(async (req, res) => {
      const buffers: Buffer[] = []
      for await (const part of req) buffers.push(Buffer.from(part))
      requests.push(JSON.parse(Buffer.concat(buffers).toString()))
      const first = requests.length === 1
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const event = (value: unknown) => res.write('data: ' + JSON.stringify(value) + '\n\n')
      if (google) {
        const candidate = (parts: unknown[], finishReason?: string) => ({
          candidates: [{ index: 0, content: { role: 'model', parts }, finishReason }],
          ...(finishReason
            ? {
                usageMetadata: {
                  promptTokenCount: 8,
                  ...(kind === 'google-partial'
                    ? {}
                    : kind === 'google-total-proven'
                      ? { thoughtsTokenCount: 1, totalTokenCount: 9 }
                      : kind === 'google-zero'
                        ? { promptTokenCount: 0, candidatesTokenCount: 0, totalTokenCount: 0 }
                        : {
                            candidatesTokenCount: 3,
                            thoughtsTokenCount: 1,
                            totalTokenCount: kind.startsWith('google-contradictory') ? 100000 : 12,
                          }),
                },
              }
            : {}),
        })
        if (
          first &&
          (kind === 'google-contradictory-length' || kind === 'google-contradictory-resume')
        ) {
          event(candidate([{ text: '前半部分' }], 'MAX_TOKENS'))
        } else if (first) {
          event(candidate([{ text: '核对工具输入', thought: true }]))
          event(
            candidate(
              [
                {
                  functionCall: { id: callId, name: 'current_time', args: { value: 'fixture' } },
                  thoughtSignature: 'Zml4dHVyZQ==',
                },
              ],
              'STOP'
            )
          )
        } else event(candidate([{ text: '工具结果确认' }], 'STOP'))
      } else {
        const response = { id: `resp_${requests.length}`, model: 'gpt-5', created_at: 1 }
        const item = {
          type: 'function_call',
          id: 'fc_fixture',
          call_id: callId,
          name: 'current_time',
          arguments: '',
        }
        const index = { item_id: item.id, output_index: 0 }
        const usage = {
          input_tokens: 8,
          output_tokens: 4,
          input_tokens_details: { cached_tokens: 0 },
          output_tokens_details: { reasoning_tokens: 1 },
        }
        let sequence_number = 0
        const frame = (value: object) => event({ ...value, sequence_number: sequence_number++ })
        frame({ type: 'response.created', response })
        if (first) {
          frame({ type: 'response.output_item.added', output_index: 0, item })
          frame({ type: 'response.function_call_arguments.delta', ...index, delta: '{"value":' })
          if (kind === 'responses-failed') {
            frame({
              type: 'response.failed',
              response: {
                ...response,
                error: { code: 'server_error', message: 'FIXTURE_PRIVATE_ERROR' },
                usage: null,
              },
            })
          } else {
            frame({ type: 'response.function_call_arguments.delta', ...index, delta: '"fixture"}' })
            frame({
              type: 'response.function_call_arguments.done',
              ...index,
              arguments: '{"value":"fixture"}',
            })
            frame({
              type: 'response.output_item.done',
              output_index: 0,
              item: { ...item, arguments: '{"value":"fixture"}', status: 'completed' },
            })
            frame({ type: 'response.completed', response: { ...response, usage } })
          }
        } else {
          const message = {
            type: 'message',
            id: 'msg_fixture',
            role: 'assistant',
            content: [{ type: 'output_text', text: '工具结果确认', annotations: [] }],
          }
          const textIndex = { item_id: message.id, output_index: 0, content_index: 0 }
          frame({
            type: 'response.output_item.added',
            output_index: 0,
            item: { ...message, content: [] },
          })
          frame({
            type: 'response.content_part.added',
            ...textIndex,
            part: { type: 'output_text', text: '', annotations: [] },
          })
          frame({ type: 'response.output_text.delta', ...textIndex, delta: '工具结果确认' })
          frame({ type: 'response.output_text.done', ...textIndex, text: '工具结果确认' })
          frame({ type: 'response.output_item.done', output_index: 0, item: message })
          frame({ type: 'response.completed', response: { ...response, usage } })
        }
      }
      res.end()
    }).listen(0, '127.0.0.1')
    await once(server, 'listening')
    const store = new AppStore()
    let executions = 0
    try {
      const config = {
        provider: google ? ('google' as const) : ('openai-responses' as const),
        baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
        apiKey: 'fixture',
        model: google ? 'gemini-2.5-flash' : 'gpt-5',
      }
      store.ensureSession('wire', 'scope')
      const run = store.start('wire', '检查实际工具', undefined, 'off')
      const env = {
        tools: {
          current_time: tool({
            description: '只读合成工具',
            inputSchema: z.object({ value: z.literal('fixture') }).strict(),
            execute: ({ value }) => {
              executions++
              return value + '-result'
            },
          }),
        },
        policy: {},
        close: async () => {},
      }
      const limits = {
        steps: kind === 'google-contradictory-resume' ? 1 : 8,
        tokens: 50000,
        timeout: 180000,
        output: 32768,
      }
      const result = await streamChat(
        store,
        run,
        createModel(config),
        env,
        64000,
        () => {},
        undefined,
        { modelConfig: config, limits }
      )
      if (
        kind === 'responses-failed' ||
        kind === 'google-partial' ||
        kind.startsWith('google-contradictory')
      ) {
        expect(result.status).toBe('paused')
        expect(requests).toHaveLength(1)
        expect(executions).toBe(0)
        expect(store.events('wire', run.id).some((e) => e.type === 'run.completed')).toBe(false)
        expect(JSON.stringify(store.events('wire', run.id))).not.toContain('FIXTURE_PRIVATE_ERROR')
        if (kind.startsWith('google-contradictory')) {
          expect(store.modelCalls('wire')[0].usage).toMatchObject({
            inputTokens: 8,
            outputTokens: 4,
            totalTokens: null,
          })
          expect(store.state('wire').budgetReason).toBe(
            kind === 'google-contradictory-resume' ? 'budget-steps' : 'budget-unknown'
          )
          expect(store.autoContinuationCount(run.id)).toBe(0)
          if (kind === 'google-contradictory-resume') {
            const resumed = store.claim('wire')
            expect(
              (
                await streamChat(
                  store,
                  resumed,
                  createModel(config),
                  env,
                  64000,
                  () => {},
                  undefined,
                  { modelConfig: config, limits: { ...limits, steps: 4 } }
                )
              ).status
            ).toBe('paused')
            expect(requests).toHaveLength(1)
            expect(executions).toBe(0)
            expect(store.state('wire').budgetReason).toBe('budget-unknown')
          }
        }
        if (kind === 'google-partial') {
          expect(store.modelCalls('wire')[0].usage).toMatchObject({
            inputTokens: 8,
            outputTokens: null,
            totalTokens: null,
          })
          expect(store.state('wire').budgetReason).toBe('budget-unknown')
        }
      } else {
        expect(result.status, JSON.stringify(store.events('wire', run.id))).toBe('completed')
        expect(requests).toHaveLength(2)
        expect(executions).toBe(1)
        expect(store.modelCalls('wire')).toHaveLength(2)
        expect(store.usage('wire').turn.totals.totalTokens).toBe(
          kind === 'google-total-proven' ? 18 : kind === 'google-zero' ? 0 : 24
        )
        expect(JSON.stringify(requests[1])).toContain('fixture-result')
        expect(JSON.stringify(requests[1])).toContain(callId)
        if (google) {
          expect(JSON.stringify(store.history('wire'))).toContain('核对工具输入')
          expect(JSON.stringify(requests[1])).toContain('Zml4dHVyZQ==')
        }
      }
    } finally {
      store.close()
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
})
