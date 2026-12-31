import { appendFileSync } from 'node:fs'
import { setTimeout } from 'node:timers/promises'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'

const server = new McpServer({ name: 'reference-fixture', version: '1' })
server.registerResource('资料', 'memory://sample', {}, async (uri) => ({
  contents: [{ uri: uri.href, text: '真实资源：安全测试' }],
}))
server.registerPrompt('review', { argsSchema: { topic: z.string() } }, ({ topic }) => ({
  messages: [{ role: 'user', content: { type: 'text', text: '审查：' + topic } }],
}))
server.registerPrompt('prototype-argument', { argsSchema: { toString: z.string() } }, (args) => ({
  messages: [{ role: 'user', content: { type: 'text', text: '审查：' + args.toString } }],
}))
// 仅取消集成测试传入 marker；记录真实 RPC 执行，非模型 fixture。
const marker = process.argv[2]
if (marker) {
  server.registerResource('slow', 'memory://slow', {}, async (uri, extra) => {
    appendFileSync(marker, 'slow\n')
    await setTimeout(2000, undefined, { signal: extra.signal })
    return { contents: [{ uri: uri.href, text: 'slow' }] }
  })
  server.registerResource('next', 'memory://next', {}, async (uri) => {
    appendFileSync(marker, 'next\n')
    return { contents: [{ uri: uri.href, text: 'next' }] }
  })
}
await server.connect(new StdioServerTransport())
