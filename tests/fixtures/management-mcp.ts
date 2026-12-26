// 真实 stdio 协议端点，仅用于测试；未实现业务 tools/call。
import { createInterface } from 'node:readline'
import { appendFileSync, existsSync } from 'node:fs'
const marker = process.argv[2]
const input = createInterface({ input: process.stdin })
input.on('line', (line) => {
  const request = JSON.parse(line) as {
    id?: string | number
    method: string
    params?: { protocolVersion?: string }
  }
  if (request.id === undefined) return
  let result: unknown
  if (request.method === 'initialize')
    result = {
      protocolVersion: request.params?.protocolVersion ?? '2025-03-26',
      capabilities: { tools: {} },
      serverInfo: { name: 'management-fixture', version: '1.0.0' },
    }
  else if (request.method === 'tools/list') {
    if (marker && existsSync(marker + '.fail')) {
      console.log(
        JSON.stringify({
          jsonrpc: '2.0',
          id: request.id,
          error: { code: -32000, message: 'FIXTURE_PRIVATE_ERROR' },
        })
      )
      return
    }
    result = {
      tools: [
        {
          name: 'inspect',
          description: '测试 MCP 真实发现',
          inputSchema: {
            type: 'object',
            properties: { query: { type: 'string', default: 'FIXTURE_PRIVATE_DEFAULT' } },
            required: ['query'],
          },
        },
      ],
    }
  } else if (request.method === 'tools/call') {
    if (marker) appendFileSync(marker, 'unexpected call\n')
    result = { content: [{ type: 'text', text: 'fixture' }] }
  } else result = {}
  console.log(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }))
})
