import { expect, it } from 'vitest'
import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { spawn, spawnSync } from 'node:child_process'
import { MockLanguageModelV4 } from 'ai/test'
import { createAgent } from '@agent-workbench/core/agent/index'
import { openEnvironment } from '@agent-workbench/core/agent/environment'
import { discoverSkills } from '@agent-workbench/core/skills/index'
import { permission, readPolicy } from '@agent-workbench/core/policy/index'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { z } from 'zod'

it('UTF-8 Skills 仅公开元数据，调用 load_skill 后返回完整中文，拒绝未注册项', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-skills-'))
  try {
    await mkdir(join(dir, 'demo'))
    await writeFile(
      join(dir, 'demo/SKILL.md'),
      '---\nname: demo\ndescription: 中文技能说明\n---\n专用技能正文。'
    )
    const skill = await discoverSkills(dir)
    expect(skill.metadata).toEqual([{ name: 'demo', description: '中文技能说明' }])
    expect(skill.loadSkill.description).not.toContain('专用技能正文')
    expect(
      await skill.loadSkill.execute?.(
        { name: 'demo' },
        { toolCallId: 's', messages: [], context: {} }
      )
    ).toContain('专用技能正文')
    await expect(
      Promise.resolve(
        skill.loadSkill.execute?.(
          { name: 'unknown' },
          { toolCallId: 's', messages: [], context: {} }
        )
      )
    ).rejects.toThrow('未注册')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('实际产品环境接入官方 stdio 和 HTTP MCP，前缀区分且外部工具不能被 allow 绕过', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-mcp-'))
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST') {
      res.writeHead(405)
      res.end()
      return
    }
    const mcp = new McpServer({ name: 'http-echo', version: '1.0.0' })
    mcp.registerTool(
      'echo',
      { description: '回显', inputSchema: { text: z.string() } },
      async ({ text }) => ({ content: [{ type: 'text', text }] })
    )
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
    await mcp.connect(transport)
    res.on('close', () => {
      void mcp.close()
    })
    await transport.handleRequest(req, res)
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = (server.address() as AddressInfo).port
  const config = join(dir, 'mcp.json')
  await writeFile(
    config,
    JSON.stringify({
      servers: [
        {
          name: 'local',
          transport: 'stdio',
          command: process.execPath,
          args: [fileURLToPath(new URL('./fixtures/echo-mcp.ts', import.meta.url))],
        },
        { name: 'remote', transport: 'http', url: `http://127.0.0.1:${port}/mcp` },
      ],
    })
  )
  try {
    const env = await openEnvironment({
      AGENT_MCP_CONFIG: config,
      AGENT_PERMISSIONS: '{"tools":{"*":"allow","mcp_remote_echo":"deny"}}',
    })
    try {
      expect(Object.keys(env.tools)).toContain('mcp_local_echo')
      expect(Object.keys(env.tools)).toContain('mcp_remote_echo')
      expect(permission('mcp_local_echo', env.tools, env.policy)).toBe('ask')
      expect(permission('mcp_remote_echo', env.tools, env.policy)).toBe('deny')
      expect(permission('bash', env.tools, env.policy)).toBe('deny')
      expect(permission('current_time', env.tools, env.policy)).toBe('allow')
      expect(permission('unknown', env.tools, env.policy)).toBe('deny')
      expect(
        permission(
          'current_time',
          env.tools,
          readPolicy('{"tools":{"*":"deny","current_time":"allow"}}')
        )
      ).toBe('deny')
      const result = await env.tools.mcp_local_echo.execute?.(
        { text: 'local' },
        { toolCallId: 'l', messages: [], context: {} }
      )
      expect(JSON.stringify(result)).toContain('"text":"local"')
      const remote = await env.tools.mcp_remote_echo.execute?.(
        { text: 'remote' },
        { toolCallId: 'r', messages: [], context: {} }
      )
      expect(JSON.stringify(remote)).toContain('"text":"remote"')
    } finally {
      await env.close()
    }
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(dir, { recursive: true, force: true })
  }
}, 20000)

it('SDK deny 确实拒绝工具执行，不是仅隐藏 UI', async () => {
  const usage = {
    inputTokens: { total: 3, noCache: 3, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: 2, text: 2, reasoning: undefined },
  }
  const model = new MockLanguageModelV4({
    doGenerate: [
      {
        content: [{ type: 'tool-call', toolCallId: 's', toolName: 'current_time', input: '{}' }],
        finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
        usage,
        warnings: [],
      },
      {
        content: [{ type: 'text', text: '已拒绝' }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage,
        warnings: [],
      },
    ],
  })
  const env = await openEnvironment({ AGENT_PERMISSIONS: '{"tools":{"current_time":"deny"}}' })
  try {
    const result = await createAgent(model, env.tools, { policy: env.policy }).generate({
      prompt: '查询当前时间',
    })
    expect(result.text).toBe('已拒绝')
    expect(JSON.stringify(model.doGenerateCalls[1].prompt)).toContain('execution-denied')
    expect(JSON.stringify(result.steps)).not.toContain('"output":3')
  } finally {
    await env.close()
  }
})

it('实际 CLI 非交互工具审批默认拒绝；TTY 审批批准后真实执行固定工作区命令', async () => {
  const requests: { messages: { role: string; content: unknown }[] }[] = []
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    const request = JSON.parse(Buffer.concat(chunks).toString())
    requests.push(request)
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const first = !request.messages.some((m: { role: string }) => m.role === 'tool')
    const rounds = first
      ? [
          [{ role: 'assistant' }, null],
          [
            {
              tool_calls: [
                {
                  index: 0,
                  id: 'call_command',
                  type: 'function',
                  function: { name: 'project_command', arguments: '{"name":"verify"}' },
                },
              ],
            },
            null,
          ],
          [{}, 'tool_calls'],
        ]
      : [
          [{ role: 'assistant' }, null],
          [{ content: '任务完成' }, null],
          [{}, 'stop'],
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
  const dataDir = await mkdtemp(join(tmpdir(), 'aw-cli-approval-'))
  const env = {
    ...process.env,
    AGENT_DATA_DIR: dataDir,
    AGENT_PROVIDER: 'compatible',
    AGENT_MODEL: 'mock',
    AGENT_BASE_URL: `http://127.0.0.1:${port}/v1`,
    AGENT_API_KEY: 'dummy',
    AGENT_WORKSPACE: dataDir,
    AGENT_WORKSPACE_MODE: 'edit',
    AGENT_TRUST_WORKSPACE_COMMANDS: '1',
    AGENT_COMMAND_ISOLATION: 'trusted',
    AGENT_WORKSPACE_COMMANDS: JSON.stringify({
      verify: [process.execPath, '-e', 'console.log("COMMAND_OK")'],
    }),
    AGENT_MCP_CONFIG: '',
    AGENT_SKILLS_DIR: '',
    AGENT_PERMISSIONS: '{"tools":{"project_command":"allow"}}',
  }
  async function cli(tty: boolean, answer = 'y') {
    const runEnv = { ...env, AGENT_SESSION: randomUUID() }
    const child = tty
      ? spawn('script', ['-q', '-e', '-c', 'pnpm chat', '/dev/null'], {
          env: runEnv,
          stdio: ['pipe', 'pipe', 'pipe'],
        })
      : spawn('pnpm', ['chat', '--prompt', '执行固定命令'], {
          env: runEnv,
          stdio: ['pipe', 'pipe', 'pipe'],
        })
    let output = '',
      stage = 0
    function handle(chunk: Buffer) {
      output += String(chunk)
      if (!tty) return
      if (stage === 0 && output.includes('你：')) {
        stage = 1
        child.stdin.write('执行固定命令\n')
      }
      if (stage === 1 && output.includes('[y/N]')) {
        stage = 2
        child.stdin.write(answer + '\n')
      }
      if (stage === 2 && output.includes('任务完成')) {
        stage = 3
        child.stdin.write('/exit\n')
      }
    }
    child.stdout.on('data', handle)
    child.stderr.on('data', handle)
    try {
      const [code] = await Promise.race([
        once(child, 'close'),
        new Promise<never>((_, reject) => {
          const timer = setTimeout(() => reject(Error('CLI 超时 ' + output)), 20_000)
          timer.unref()
        }),
      ])
      expect(code, output).toBe(0)
      return output
    } finally {
      if (child.exitCode === null) child.kill('SIGTERM')
    }
  }
  try {
    const denied = await cli(false)
    expect(denied).toContain('任务完成')
    expect(denied).not.toContain('[结果] ')
    expect(JSON.stringify(requests[1])).toMatch(/denied|拒绝/i)
    // Ubuntu CI 有 util-linux script；其他 OS 仍执行上述真实非交互安全测试。
    if (spawnSync('script', ['--version']).status === 0) {
      const approved = await cli(true)
      expect(approved).toContain('[结果]')
      expect(approved).toContain('COMMAND_OK')
      expect(approved).toContain('任务完成')
      expect(JSON.stringify(requests.at(-1)?.messages)).toContain('COMMAND_OK')
      const refused = await cli(true, 'n')
      expect(refused).not.toContain('[结果] ')
      expect(JSON.stringify(requests.at(-1))).toMatch(/denied|拒绝/i)
    }
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(dataDir, { recursive: true, force: true })
  }
}, 70000)
