// 真实本地 JSONL 端点。记录启动与工具执行，不访问外网。
import { appendFileSync, existsSync } from 'node:fs'
import { createInterface } from 'node:readline'
const [, , marker, mode] = process.argv
appendFileSync(marker, 'start:' + process.pid + '\n')
const input = createInterface({ input: process.stdin })
if (mode === 'hang-init' || mode === 'hang-list') {
  process.on('SIGTERM', () => {}) // 验证 SDK 原始 SIGTERM 不能终止的子进程。
  setInterval(() => {}, 1000)
}
input.on('line', (line) => {
  const request = JSON.parse(line)
  if (request.id === undefined) return
  const send = (result: unknown) =>
    console.log(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }))
  const fail = (code = -32000) =>
    console.log(
      JSON.stringify({
        jsonrpc: '2.0',
        id: request.id,
        error: { code, message: 'PRIVATE_MCP_ERROR' },
      })
    )
  if (request.method === 'server/discover') {
    if (mode !== 'hang-init') fail(-32601)
  } else if (request.method === 'initialize') {
    if (mode !== 'hang-init')
      send({
        protocolVersion: request.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'fixture', version: '1' },
      })
  } else if (request.method === 'tools/list') {
    appendFileSync(marker, 'list\n')
    if (mode === 'hang-list') return
    if (existsSync(marker + '.fail') || (mode === 'page-failure' && request.params?.cursor))
      return fail()
    const tool = (name: string) => ({
      name,
      description: '真实工具',
      inputSchema: {
        type: 'object',
        properties: { query: { type: 'string', default: 'PRIVATE_MCP_DEFAULT' } },
      },
    })
    if (mode === 'oversized')
      return send({ tools: Array.from({ length: 65 }, (_, i) => tool('n' + i)) })
    if (mode === 'duplicate') return send({ tools: [tool('inspect'), tool('inspect')] })
    if (mode === 'malformed') return console.log('{"jsonrpc":"2.0","id":{},"result":null}')
    send({
      tools: [tool(request.params?.cursor ? 'next' : 'inspect')],
      ...(mode === 'page-loop' ||
      (!request.params?.cursor && (mode === 'page-ok' || mode === 'page-failure'))
        ? { nextCursor: 'next-page' }
        : {}),
    })
  } else if (request.method === 'tools/call') {
    appendFileSync(marker, 'call\n')
    send({ content: [{ type: 'text', text: 'fixture' }] })
  } else send({})
})
