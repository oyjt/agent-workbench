import { expect, it } from 'vitest'
import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { generateText, streamText } from 'ai'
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
