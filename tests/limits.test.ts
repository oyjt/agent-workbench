import { it, expect } from 'vitest'
import { createAgent } from '@agent-workbench/core/agent/index'
import { MockLanguageModelV4 } from 'ai/test'
import { simulateReadableStream } from 'ai'
import { openEnvironment } from '@agent-workbench/core/agent/environment'
import { runLimits } from '@agent-workbench/core/agent/limits'
import { streamChat } from '@agent-workbench/core/agent/chat'
import { AppStore } from '@agent-workbench/core/storage/index'
it('默认输出预算为 32768，显式 auto 交给 Provider，Agent 不再回退到 4096', async () => {
  expect(runLimits({}).output).toBe(32768)
  expect(runLimits({ AGENT_MAX_OUTPUT_TOKENS: '65536' }).output).toBe(65536)
  expect(runLimits({ AGENT_MAX_OUTPUT_TOKENS: 'auto' }).output).toBeNull()
  for (const [output, expected] of [
    [32768, 32768],
    [65536, 65536],
    [null, undefined],
  ] as const) {
    const model = new MockLanguageModelV4({
      doGenerate: {
        content: [{ type: 'text', text: '完成' }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: {
          inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 1, text: 1, reasoning: 0 },
        },
        warnings: [],
      },
    })
    await createAgent(model, {}, { maxOutputTokens: output }).generate({ prompt: 'hi' })
    expect(model.doGenerateCalls[0]?.maxOutputTokens).toBe(expected)
  }
})
it('资源配置严格校验，运行 Token 上限达到后不能继续模型调用或盲目恢复', async () => {
  expect(() => runLimits({ AGENT_MAX_STEPS: '99' })).toThrow()
  expect(() => runLimits({ AGENT_RUN_TIMEOUT_MS: '0' })).toThrow()
  expect(() => runLimits({ AGENT_MAX_OUTPUT_TOKENS: 'NaN' })).toThrow()
  const store = new AppStore()
  const env = await openEnvironment({ AGENT_RUN_MAX_TOKENS: '12', AGENT_MAX_OUTPUT_TOKENS: '128' })
  try {
    store.ensureSession('s', 'scope')
    const run = store.start('s', '执行任务')
    let calls = 0
    const model = new MockLanguageModelV4({
      doStream: async (options) => {
        calls++
        expect(options.maxOutputTokens).toBe(128)
        return {
          stream: simulateReadableStream({
            chunks: [
              {
                type: 'tool-call',
                toolCallId: 'c1',
                toolName: 'update_plan',
                input: '{"items":[]}',
              },
              {
                type: 'finish',
                finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
                usage: {
                  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
                  outputTokens: { total: 2, text: 2, reasoning: 0 },
                },
              },
            ],
          }),
        }
      },
    })
    const result = await streamChat(store, run, model, env, 64000, () => {})
    expect(result.status).toBe('paused')
    expect(result.message).toContain('Token 预算')
    expect(calls).toBe(1)
    expect((await streamChat(store, store.claim('s'), model, env, 64000, () => {})).status).toBe(
      'paused'
    )
    expect(calls).toBe(1)
  } finally {
    await env.close()
    store.close()
  }
})
