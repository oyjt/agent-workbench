import { it, expect } from 'vitest'
import { createServer } from 'node:http'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'

/** 独立真实评测入口仅连接本地合成 HTTP 服务，明确不触发付费请求。 */
it('真实评测入口未确认不请求、尊重权限与预算、严格验证数字且不伪造用量', async () => {
  const requests: Record<string, unknown>[] = []
  let answer = '142'
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const part of req) chunks.push(Buffer.from(part))
    requests.push(JSON.parse(Buffer.concat(chunks).toString()))
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    for (const [delta, finish] of [
      [{ role: 'assistant' }, null],
      [{ content: answer }, null],
      [{}, 'stop'],
    ])
      res.write(
        'data: ' +
          JSON.stringify({
            id: 'local',
            object: 'chat.completion.chunk',
            created: 1,
            model: 'fixture',
            choices: [{ index: 0, delta, finish_reason: finish }],
          }) +
          '\n\n'
      )
    // 故意不返回 usage，报告必须保留 null 与 0 coverage，而非伪造 0 Token。
    res.end('data: [DONE]\n\n')
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const dir = await mkdtemp(join(tmpdir(), 'awb-live-eval-test-'))
  const env = {
    PATH: process.env.PATH,
    AGENT_PROVIDER: 'compatible',
    AGENT_MODEL: 'fixture',
    AGENT_API_KEY: 'LOCAL_FIXTURE_ONLY',
    AGENT_BASE_URL: 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/v1',
    AGENT_DATA_DIR: dir,
    AGENT_SEARCH_PROVIDER: 'native',
    AGENT_SEARCH_MODE: 'off',
    AGENT_PERMISSIONS: JSON.stringify({ tools: { '*': 'deny' } }),
    AGENT_MAX_OUTPUT_TOKENS: '64',
    AGENT_MAX_STEPS: '1',
    AGENT_RUN_MAX_TOKENS: '4096',
    AGENT_PRESET: 'general',
  }
  const invoke = (args: string[]) =>
    new Promise<{ code: number | string | null; stdout: string; stderr: string }>((resolve) => {
      execFile(
        process.execPath,
        ['benchmarks/agent-live-eval.ts', ...args],
        { env, timeout: 25000 },
        (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr })
      )
    })
  try {
    expect((await invoke(['--profile', 'default'])).code).toBe(2)
    expect(requests).toHaveLength(0)
    const wrong = await invoke(['--confirm-paid', '--profile', 'default', '--native-search'])
    expect(wrong.code).toBe(1)
    const report = JSON.parse(wrong.stdout)
    expect(report).toMatchObject({
      total: 1,
      success: 0,
      results: expect.arrayContaining([
        expect.objectContaining({
          case: 'document-analysis',
          status: 'failed',
          inputTokens: null,
          outputTokens: null,
          inputTokenReports: 0,
          outputTokenReports: 0,
        }),
        expect.objectContaining({ case: 'tool-calling', status: 'not-run' }),
        expect.objectContaining({ case: 'code-modification', status: 'not-run' }),
        expect.objectContaining({ case: 'long-task-plan', status: 'not-run' }),
        expect.objectContaining({ case: 'native-search', status: 'not-run' }),
      ]),
    })
    expect(requests).toHaveLength(1)
    expect(requests[0].max_tokens ?? requests[0].max_completion_tokens).toBe(64)
    expect(requests[0].tools ?? []).toEqual([])
    answer = '42'
    const right = await invoke(['--confirm-paid', '--profile', 'default'])
    expect(right.code).toBe(0)
    expect(JSON.parse(right.stdout)).toMatchObject({ success: 1, total: 1, successRate: 1 })
    expect(requests).toHaveLength(2)
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(dir, { recursive: true, force: true })
  }
}, 60000)
