// 可选真实 Browser MCP 测试：外部官方 MCP 及 Chromium 路径由开发者显式提供。
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { MockLanguageModelV4 } from 'ai/test'
import { simulateReadableStream } from 'ai'
import { openEnvironment } from '@agent-workbench/core/agent/environment'
import { streamChat } from '@agent-workbench/core/agent/chat'
import { AppStore } from '@agent-workbench/core/storage/index'
import { permission } from '@agent-workbench/core/policy/index'

const entry = process.env.PLAYWRIGHT_MCP_ENTRY,
  chromium = process.env.CHROMIUM_PATH
if (!entry || !chromium || !existsSync(entry) || !existsSync(chromium))
  throw Error('请明确设置 PLAYWRIGHT_MCP_ENTRY 和 CHROMIUM_PATH，参见 docs/guides/browser.md')

const dir = await mkdtemp(join(tmpdir(), 'aw-browser-mcp-'))
const store = new AppStore()
let env: Awaited<ReturnType<typeof openEnvironment>> | undefined
let visits = 0
const marker = 'Workbench Browser 实际导航验证'
const server = createServer((req, res) => {
  if (req.url === '/fixture') visits++
  res.writeHead(req.url === '/fixture' ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' })
  res.end(
    req.url === '/fixture'
      ? '<!doctype html><html lang="zh-CN"><title>本地 MCP 验证</title><main><h1>' +
          marker +
          '</h1><p>本地页面读取成功</p></main></html>'
      : ''
  )
}).listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
const url = origin + '/fixture'
const navigation = 'mcp_browser_browser_navigate',
  snapshot = 'mcp_browser_browser_snapshot'
const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 2, text: 2, reasoning: 0 },
}
function call(name: string, id: string, input: object, verify?: string) {
  return new MockLanguageModelV4({
    doStream: async (options) => {
      if (verify)
        assert(JSON.stringify(options.prompt).includes(verify), '模型输入缺少真实页面结果')
      return {
        stream: simulateReadableStream({
          chunks: [
            { type: 'tool-call', toolCallId: id, toolName: name, input: JSON.stringify(input) },
            { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage },
          ],
        }),
      }
    },
  })
}
function finish(verify?: string) {
  return new MockLanguageModelV4({
    doStream: async (options) => {
      if (verify)
        assert(JSON.stringify(options.prompt).includes(verify), '模型输入缺少真实页面快照')
      return {
        stream: simulateReadableStream({
          chunks: [
            { type: 'text-start', id: 't' },
            { type: 'text-delta', id: 't', delta: '已结束测试' },
            { type: 'text-end', id: 't' },
            { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage },
          ],
        }),
      }
    },
  })
}

try {
  const home = join(dir, 'home'),
    cache = join(home, '.cache'),
    configHome = join(home, '.config')
  await mkdir(cache, { recursive: true })
  await mkdir(configHome, { recursive: true })
  const config = join(dir, 'mcp.json')
  await writeFile(
    config,
    JSON.stringify({
      servers: [
        {
          name: 'browser',
          transport: 'stdio',
          command: process.execPath,
          args: [
            entry,
            '--headless',
            '--isolated',
            '--browser',
            'chrome',
            '--no-webmcp',
            '--image-responses',
            'omit',
            '--executable-path',
            chromium,
            '--allowed-origins',
            origin,
            '--output-dir',
            dir,
            // 仅用于无法启用 Chromium 沙箱的可丢弃本地测试机，不用于实际浏览。
            ...(process.env.AW_MCP_NO_SANDBOX === '1' ? ['--no-sandbox'] : ['--sandbox']),
          ],
          env: { HOME: home, XDG_CACHE_HOME: cache, XDG_CONFIG_HOME: configHome },
        },
      ],
    })
  )
  env = await openEnvironment({
    AGENT_MCP_CONFIG: config,
    AGENT_DEFER_TOOLS: 'off',
    AGENT_RUN_TIMEOUT_MS: '120000',
    AGENT_PERMISSIONS: JSON.stringify({
      tools: {
        mcp_browser_browser_run_code: 'deny',
        mcp_browser_browser_run_code_unsafe: 'deny',
        mcp_browser_browser_evaluate: 'deny',
      },
    }),
  })
  assert(Object.hasOwn(env.tools, navigation), '未发现真实 MCP 导航工具')
  assert(Object.hasOwn(env.tools, snapshot), '未发现真实 MCP 快照工具')
  assert.equal(permission(navigation, env.tools, env.policy), 'ask')
  assert.equal(permission(snapshot, env.tools, env.policy), 'ask')
  store.ensureSession('browser', 'browser-smoke')
  let run = store.start('browser', '拒绝此次导航')
  assert.equal(
    (await streamChat(store, run, call(navigation, 'denied', { url }), env, 64000, () => {}))
      .status,
    'awaiting'
  )
  assert.equal(visits, 0)
  store.decide('browser', store.pending(run.id)[0].id, false)
  assert.equal(
    (await streamChat(store, store.claim('browser'), finish(), env, 64000, () => {})).status,
    'completed'
  )
  assert.equal(visits, 0, '拒绝不应导致真实浏览器请求')

  run = store.start('browser', '访问并读取本地页面')
  assert.equal(
    (await streamChat(store, run, call(navigation, 'navigate', { url }), env, 64000, () => {}))
      .status,
    'awaiting'
  )
  assert.equal(visits, 0)
  store.decide('browser', store.pending(run.id)[0].id, true)
  assert.equal(
    (
      await streamChat(
        store,
        store.claim('browser'),
        call(snapshot, 'snapshot', {}, '本地 MCP 验证'),
        env,
        64000,
        () => {}
      )
    ).status,
    'awaiting'
  )
  assert(visits > 0, '批准后应真实访问本地 HTTP 页面')
  assert.equal(store.pending(run.id)[0].tool, snapshot)
  store.decide('browser', store.pending(run.id)[0].id, true)
  assert.equal(
    (await streamChat(store, store.claim('browser'), finish(marker), env, 64000, () => {})).status,
    'completed'
  )
  assert(JSON.stringify(store.history('browser')).includes(marker))
  assert.equal(store.events('browser', run.id).filter((e) => e.type === 'tool.completed').length, 2)
  console.log('Browser MCP 真实导航、读取、拒绝、审批及 SQLite 会话结果记录验证全部通过')
} finally {
  try {
    await env?.close()
  } finally {
    store.close()
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(dir, { recursive: true, force: true })
  }
}
