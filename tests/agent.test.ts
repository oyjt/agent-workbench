import { expect, it } from 'vitest'
import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { loadConfig } from '@agent-workbench/core/config/index'

it('配置校验三个官方 Provider；兼容接口必须显式 URL，拒绝 URL 内嵌凭据', () => {
  for (const provider of ['openai', 'anthropic', 'compatible']) {
    const config = loadConfig({
      AGENT_PROVIDER: provider,
      AGENT_MODEL: 'mock',
      ...(provider === 'compatible' ? { AGENT_BASE_URL: 'http://localhost:1234/v1' } : {}),
    })
    expect(config.provider).toBe(provider)
  }
  expect(() => loadConfig({ AGENT_PROVIDER: 'compatible', AGENT_MODEL: 'mock' })).toThrow(
    'AGENT_BASE_URL'
  )
  expect(() =>
    loadConfig({
      AGENT_PROVIDER: 'openai',
      AGENT_MODEL: 'mock',
      AGENT_BASE_URL: 'https://user:secret@example.com/v1',
    })
  ).toThrow('Base URL')
  expect(() => loadConfig({ AGENT_PROVIDER: 'gateway', AGENT_MODEL: 'mock' })).toThrow('provider')
})

it('实际 pnpm chat 入口通过兼容 HTTP SSE 完成工具调用、多轮对话和退出', async () => {
  const requests: { messages: { role: string; content: unknown }[] }[] = []
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    const request = JSON.parse(Buffer.concat(chunks).toString())
    requests.push(request)
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const rounds =
      requests.length === 1
        ? [
            [{ role: 'assistant' }, null],
            [
              {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_time',
                    type: 'function',
                    function: { name: 'current_time', arguments: '{}' },
                  },
                ],
              },
              null,
            ],
            [{}, 'tool_calls'],
          ]
        : [
            [{ role: 'assistant' }, null],
            [
              {
                content:
                  requests.length === 2
                    ? '已查询时间'
                    : requests.length === 3
                      ? '已记住上一轮'
                      : requests.length === 4
                        ? '截断首段'
                        : '续接尾段',
              },
              null,
            ],
            [{}, requests.length === 4 ? 'length' : 'stop'],
          ]
    for (const [delta, reason] of rounds)
      res.write(
        'data: ' +
          JSON.stringify({
            id: 'mock',
            object: 'chat.completion.chunk',
            created: 1,
            model: 'mock',
            choices: [{ index: 0, delta, finish_reason: reason }],
            ...(reason
              ? { usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } }
              : {}),
          }) +
          '\n\n'
      )
    res.end('data: [DONE]\n\n')
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = (server.address() as AddressInfo).port
  const dir = await mkdtemp(join(tmpdir(), 'aw-chat-test-'))
  const childEnv = {
    ...process.env,
    AGENT_PROVIDER: 'compatible',
    AGENT_MODEL: 'mock',
    AGENT_BASE_URL: `http://127.0.0.1:${port}/v1`,
    AGENT_API_KEY: 'dummy',
    AGENT_WORKSPACE: '',
    AGENT_MCP_CONFIG: '',
    AGENT_SKILLS_DIR: '',
    AGENT_PERMISSIONS: '',
    AGENT_DATA_DIR: dir,
    AGENT_SESSION: 'test',
  }
  const child = spawn('pnpm', ['chat'], { env: childEnv, stdio: ['pipe', 'pipe', 'pipe'] })
  let output = ''
  child.stdout.on('data', (chunk) => (output += String(chunk)))
  child.stderr.on('data', (chunk) => (output += String(chunk)))
  const wait = once(child, 'close')
  child.stdin.end('获取当前时间\n上一轮结果是什么？\n长回答测试\n/exit\n')
  try {
    const [code] = await Promise.race([
      wait,
      new Promise<never>((_, reject) => {
        const timer = setTimeout(() => reject(Error('CLI 超时：' + output)), 20_000)
        timer.unref()
      }),
    ])
    expect(code, output).toBe(0)
    expect(output).toContain('[工具] current_time')
    expect(output).toMatch(/\[结果\] "\d{4}-\d{2}-\d{2}T/)
    expect(output).toContain('已查询时间')
    expect(output).toContain('已记住上一轮')
    expect(requests).toHaveLength(5)
    expect(
      requests[1].messages.some(
        (m) => m.role === 'tool' && /\d{4}-\d{2}-\d{2}T/.test(JSON.stringify(m.content))
      )
    ).toBe(true)
    expect(JSON.stringify(requests[2].messages)).toContain('已查询时间')
    expect(output).toContain('截断首段续接尾段')
    expect(JSON.stringify(requests[4].messages)).toContain('截断首段')
    const reopened = spawn('pnpm', ['chat'], { env: childEnv, stdio: ['pipe', 'pipe', 'pipe'] })
    let historical = ''
    reopened.stdout.on('data', (chunk) => (historical += String(chunk)))
    reopened.stderr.on('data', (chunk) => (historical += String(chunk)))
    const closed = once(reopened, 'close')
    reopened.stdin.end('/history\n/exit\n')
    expect((await closed)[0], historical).toBe(0)
    expect(historical).toContain('已查询时间')
    expect(historical).toContain('截断首段')
    expect(historical).toContain('续接尾段')
    expect(historical).not.toContain('[Workbench 续写]')
    const printed = spawn('pnpm', ['chat', '--history'], {
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let nonInteractive = ''
    printed.stdout.on('data', (chunk) => (nonInteractive += String(chunk)))
    printed.stderr.on('data', (chunk) => (nonInteractive += String(chunk)))
    expect((await once(printed, 'close'))[0], nonInteractive).toBe(0)
    expect(nonInteractive).toContain('截断首段')
    expect(nonInteractive).toContain('续接尾段')
    expect(nonInteractive).not.toContain('[Workbench 续写]')
    expect(requests).toHaveLength(5)
  } finally {
    if (child.exitCode === null) child.kill('SIGTERM')
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(dir, { recursive: true, force: true })
  }
}, 30_000)
