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
await server.connect(new StdioServerTransport())
