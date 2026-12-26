// 真实本地 stdio MCP 协议；仅本测试记录进程启动、握手和工具调用。
import { appendFileSync, existsSync } from 'node:fs'
import { createInterface } from 'node:readline'
const marker = process.argv[2]
appendFileSync(marker, 'start\n')
const input = createInterface({ input: process.stdin })
input.on('line', (line) => {
  const request = JSON.parse(line) as {
    id?: string | number
    method: string
    params?: { protocolVersion?: string }
  }
  if (request.id === undefined) return
  let result: unknown
  if (request.method === 'initialize') {
    if (existsSync(marker + '.fail')) {
      console.log(
        JSON.stringify({
          jsonrpc: '2.0',
          id: request.id,
          error: { code: -32000, message: 'PRIVATE_MCP_FIXTURE_ERROR' },
        })
      )
      return
    }
    result = {
      protocolVersion: request.params?.protocolVersion ?? '2025-03-26',
      capabilities: { tools: {} },
      serverInfo: { name: 'managed-fixture', version: '1.0.0' },
    }
  } else if (request.method === 'tools/list')
    result = {
      tools: [
        {
          name: 'inspect',
          description: '受管 fixture 工具',
          inputSchema: { type: 'object', properties: {} },
        },
      ],
    }
  else if (request.method === 'tools/call') {
    appendFileSync(marker, 'unexpected call\n')
    result = { content: [{ type: 'text', text: 'fixture' }] }
  } else result = {}
  console.log(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }))
})
