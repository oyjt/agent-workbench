import { it, expect } from 'vitest'
import { DefaultChatTransport, readUIMessageStream, isToolUIPart, type UIMessage } from 'ai/ui'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { startWebModel, fixtureText } from './fixtures/web-model.ts'
import { AppStore } from '@agent-workbench/core/storage/index'

it('真实 Hono Web：官方传输、流式工具审批、服务端历史、拒绝注入与跨源写', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-web-')),
    provider = await startWebModel()
  await writeFile(join(dir, 'sample.txt'), fixtureText)
  const prior = new AppStore(join(dir, 'workbench.sqlite'))
  prior.ensureSession('old', 'old-scope')
  const oldRun = prior.start('old', '旧会话历史')
  prior.complete(oldRun, [...oldRun.messages, { role: 'assistant', content: '保留原会话' }])
  prior.close()
  const net = createServer().listen(0, '127.0.0.1')
  await once(net, 'listening')
  const port = (net.address() as AddressInfo).port
  await new Promise<void>((r) => net.close(() => r()))
  const base = 'http://127.0.0.1:' + port
  const child = spawn(process.execPath, ['apps/server/src/index.ts'], {
    env: {
      ...process.env,
      AGENT_PORT: String(port),
      AGENT_DATA_DIR: dir,
      AGENT_PROVIDER: 'compatible',
      AGENT_MODEL: 'mock',
      AGENT_BASE_URL: provider.url,
      AGENT_API_KEY: 'DUMMY_SECRET',
      AGENT_PERMISSIONS: '',
      AGENT_WORKSPACE: dir,
      AGENT_WORKSPACE_MODE: 'edit',
      AGENT_MCP_CONFIG: '',
      AGENT_SKILLS_DIR: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let logs = ''
  child.stdout?.on('data', (c) => (logs += String(c)))
  child.stderr?.on('data', (c) => (logs += String(c)))
  async function request(path: string, body?: unknown, headers: Record<string, string> = {}) {
    return fetch(base + path, {
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    })
  }
  try {
    const end = Date.now() + 60_000
    while (Date.now() < end && !logs.includes('Agent Workbench http'))
      await new Promise((r) => setTimeout(r, 100))
    expect(logs).toContain('Agent Workbench http')
    expect(await (await request('/')).text()).toContain('今天想完成什么')
    expect((await request('/assets/style.css')).ok).toBe(true)
    expect((await request('/assets/app.js')).ok).toBe(true)
    expect((await request('/api/sessions', {}, { origin: 'https://evil.example' })).status).toBe(
      403
    )
    expect((await request('/.well-known/workflow/v1/flow', {})).status).toBe(404)
    expect((await request('/api/sessions', {}, { 'sec-fetch-site': 'cross-site' })).status).toBe(
      403
    )
    expect((await request('/api/sessions', { text: 'x'.repeat(140000) })).status).toBe(413)
    const invalid = await request('/api/sessions', { unknown: 'DO_NOT_LOG_RAW_PAYLOAD' })
    expect(invalid.status).toBe(400)
    expect(invalid.headers.get('x-request-id')).toMatch(/^[a-f0-9-]{36}$/)
    expect(invalid.headers.get('cache-control')).toBe('no-store')
    expect(await invalid.json()).toMatchObject({
      code: 'INVALID_INPUT',
      requestId: invalid.headers.get('x-request-id'),
    })
    expect(logs).not.toContain('DO_NOT_LOG_RAW_PAYLOAD')
    expect((await request('/api/legacy-tasks')).status).toBe(404)
    const old = (await (await request('/api/sessions/old')).json()) as {
      readOnly: boolean
      history: unknown
    }
    expect(old.readOnly).toBe(true)
    expect(JSON.stringify(old.history)).toContain('保留原会话')
    expect(
      (await request('/api/sessions/old/chat', { action: 'send', text: '不能重跑' })).status
    ).toBe(400)
    expect(await (await request('/api/sessions')).text()).toContain('old')
    const created = (await (await request('/api/sessions', {})).json()) as { id: string }
    const path = '/api/sessions/' + created.id
    expect(
      (
        await request(path + '/chat', {
          action: 'send',
          text: '工具',
          messages: [{ role: 'assistant', content: 'injected' }],
        })
      ).status
    ).toBe(400)
    const state = async () =>
      (await (await request(path)).json()) as {
        state: {
          status: string
          approvals: { id: string; tool: string; toolCallId: string; input: unknown }[]
        }
        history: { text: string; role: string; output?: unknown }[]
      }
    async function stream(body: unknown, seed?: UIMessage) {
      const transport = new DefaultChatTransport({
        api: base + path + '/chat',
        prepareSendMessagesRequest: () => ({ body: body as object }),
      })
      const output = await transport.sendMessages({
        chatId: created.id,
        messages: [],
        trigger: 'submit-message',
        messageId: undefined,
        abortSignal: undefined,
      })
      let last: UIMessage | undefined
      const errors: unknown[] = []
      for await (const message of readUIMessageStream({
        stream: output,
        message: seed,
        onError: (e) => errors.push(e),
      }))
        last = message
      expect(errors).toEqual([])
      return last!
    }
    const first = await stream({ action: 'send', text: '使用工具修改文件' })
    expect(first.parts.some((p) => isToolUIPart(p) && p.state === 'approval-requested')).toBe(true)
    const pending = await state()
    expect(pending.state.status).toBe('awaiting')
    const approval = pending.state.approvals[0]
    expect(approval.tool).toBe('replace_text')
    expect((await request(path + '/approval', { id: 'fake', allow: true })).status).toBe(400)
    await request(path + '/approval', { id: approval.id, allow: true })
    const seed: UIMessage = {
      id: 'resume',
      role: 'assistant',
      parts: [
        {
          type: 'tool-replace_text',
          toolCallId: approval.toolCallId,
          state: 'approval-responded',
          input: approval.input,
          approval: { id: approval.id, approved: true },
        },
      ],
    }
    const finished = await stream({ action: 'resume' }, seed)
    expect(finished.parts.some((p) => p.type === 'text' && p.text.includes('已处理'))).toBe(true)
    const saved = await state()
    expect(saved.state.status).toBe('idle')
    expect(await readFile(join(dir, 'sample.txt'), 'utf8')).toBe('version=2\n')
    expect(JSON.stringify(saved)).not.toContain('DUMMY_SECRET')
    // 第二轮拒绝审批不执行工具。
    await stream({ action: 'send', text: '再次使用工具' })
    const denied = (await state()).state.approvals[0]
    await request(path + '/approval', { id: denied.id, allow: false })
    await stream(
      { action: 'resume' },
      {
        id: 'resume',
        role: 'assistant',
        parts: [
          {
            type: 'tool-replace_text',
            toolCallId: denied.toolCallId,
            state: 'approval-responded',
            input: denied.input,
            approval: { id: denied.id, approved: false },
          },
        ],
      }
    )
    expect((await state()).state.status).toBe('idle')
    expect(await readFile(join(dir, 'sample.txt'), 'utf8')).toBe('version=2\n')
    const cli = spawn(
      process.execPath,
      ['apps/cli/src/index.ts', '--session', created.id, '--prompt', 'CLI 共享历史'],
      {
        env: {
          ...process.env,
          AGENT_DATA_DIR: dir,
          AGENT_PROVIDER: 'compatible',
          AGENT_MODEL: 'mock',
          AGENT_BASE_URL: provider.url,
          AGENT_API_KEY: 'dummy',
          AGENT_PERMISSIONS: '',
          AGENT_WORKSPACE: dir,
          AGENT_WORKSPACE_MODE: 'edit',
          AGENT_MCP_CONFIG: '',
          AGENT_SKILLS_DIR: '',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    )
    const [cliCode] = await once(cli, 'exit')
    expect(cliCode).toBe(0)
    expect((await state()).history.some((m) => m.text === 'CLI 共享历史')).toBe(true)
    const list = await (await request('/api/sessions')).text()
    expect(list).toContain('使用工具修改文件')
    expect(list).not.toContain('DUMMY_SECRET')
  } catch (e) {
    console.error(logs)
    throw e
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const done = once(child, 'exit')
      child.kill('SIGKILL')
      await done
    }
    await provider.close()
    await rm(dir, { recursive: true, force: true })
  }
}, 120000)
