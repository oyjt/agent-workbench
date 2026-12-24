import { describe, expect, it } from 'vitest'
import { simulateReadableStream } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { AgentRuntime, type RunEvent } from '../src/runtime/index.ts'
import { createModel, readConfig } from '../src/providers/index.ts'
import { createApp } from '../src/web/app.ts'

function fixture() {
  return new MockLanguageModelV3({
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [
          { type: 'text-start', id: 'text' },
          { type: 'text-delta', id: 'text', delta: '你好' },
          { type: 'text-delta', id: 'text', delta: '，世界' },
          { type: 'text-end', id: 'text' },
          { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage: {
            inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
            outputTokens: { total: 5, text: 5, reasoning: undefined },
          } },
        ],
      }),
    }),
  })
}

describe('共享 Runtime', () => {
  it('流式输出并保存完整的消息，后续调用保留上下文', async () => {
    const model = fixture()
    const runtime = new AgentRuntime(model)
    const events: RunEvent[] = []
    await runtime.run('你好', e => events.push(e))
    expect(events).toEqual([{ type: 'text', text: '你好' }, { type: 'text', text: '，世界' }, { type: 'done' }])
    await runtime.run('第二次', () => {})
    expect(runtime.messages).toHaveLength(4)
    expect(model.doStreamCalls[1].prompt.map(m => m.role)).toEqual(['system', 'user', 'assistant', 'user'])
  })
  it('错误或取消不提交失败轮次', async () => {
    const runtime = new AgentRuntime(new MockLanguageModelV3({ doStream: async () => { throw Error('secret') } }))
    const events: RunEvent[] = []
    await runtime.run('你好', e => events.push(e))
    expect(runtime.messages).toHaveLength(0)
    expect(JSON.stringify(events)).not.toContain('secret')
    expect(events.at(-1)?.type).toBe('error')
  })
  it('并发请求被拒绝', async () => {
    const runtime = new AgentRuntime(fixture())
    const first = runtime.run('一', () => {})
    await expect(runtime.run('二', () => {})).rejects.toThrow('正在运行')
    await first
  })
  it('支持多供应商模型工厂，无需网络', () => {
    for (const provider of ['openai', 'anthropic', 'google', 'compatible', 'gateway'] as const) {
      const config = readConfig({ AGENT_PROVIDER: provider, AGENT_MODEL: 'mock/model', ...(provider === 'compatible' ? { AGENT_BASE_URL: 'http://localhost:8080/v1' } : {}) })
      expect(createModel(config)).toBeDefined()
    }
    expect(() => readConfig({ AGENT_PROVIDER: 'invalid', AGENT_MODEL: 'mock' })).toThrow()
  })
  it('Hono API 拒绝跨域及非本地域名，返回真实流式事件', async () => {
    const runtime = new AgentRuntime(fixture())
    const app = createApp(runtime, 3000)
    const headers = { host: '127.0.0.1:3000', origin: 'http://127.0.0.1:3000', 'content-type': 'application/json' }
    const req = (override: Record<string, string> = {}) => app.request('/api/chat', { method: 'POST', headers: { ...headers, ...override }, body: JSON.stringify({ input: '你好' }) })
    expect((await req({ origin: 'https://evil.example' })).status).toBe(403)
    expect((await req({ host: 'evil.example' })).status).toBe(403)
    const response = await req()
    expect(response.status).toBe(200)
    expect(response.headers.get('content-security-policy')).toContain("script-src 'self'")
    expect(await response.text()).toContain('"type":"done"')
    expect(runtime.messages).toHaveLength(2)
  })
})
