import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createMCPClient, type MCPClient } from '@ai-sdk/mcp'
import { StdioMCPTransport } from '@ai-sdk/mcp/mcp-stdio'
import { asSchema, type ToolSet } from 'ai'
import type { McpServerInfo } from '@agent-workbench/protocol/search'
import { z } from 'zod'

const identifier = z.string().regex(/^[a-z][a-z0-9_-]{0,19}$/)
const urlSchema = z.url({ protocol: /^https?$/ }).refine((value) => {
  try {
    const url = new URL(value)
    return (
      !url.username &&
      !url.password &&
      !url.hash &&
      (url.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    )
  } catch {
    return false
  }
}, '远程 MCP 需 HTTPS，本地可使用 HTTP')
const configSchema = z
  .object({
    servers: z
      .array(
        z.discriminatedUnion('transport', [
          z
            .object({
              name: identifier,
              transport: z.literal('stdio'),
              command: z.string().min(1),
              args: z.array(z.string()).max(32).default([]),
              env: z.record(z.string(), z.string()).default({}),
            })
            .strict(),
          z
            .object({
              name: identifier,
              transport: z.literal('http'),
              url: urlSchema,
              headers: z.record(z.string(), z.string()).default({}),
            })
            .strict(),
        ])
      )
      .max(8),
  })
  .strict()

export function parseMcpConfig(value: unknown) {
  const config = configSchema.parse(value)
  if (new Set(config.servers.map((s) => s.name)).size !== config.servers.length)
    throw Error('MCP 服务名称重复')
  return config
}
export async function readMcpConfig(path: string) {
  const raw = await readFile(path, 'utf8')
  if (Buffer.byteLength(raw) > 64_000) throw Error('MCP 配置过大')
  return {
    config: parseMcpConfig(JSON.parse(raw)),
    hash: createHash('sha256').update(raw).digest('hex'),
  }
}
export type McpDefinition = ReturnType<typeof parseMcpConfig>['servers'][number]
type Server = McpDefinition
async function connect(server: Server) {
  // 不接受客户端命令、URL、环境变量或头部；仅采用用户可信的服务端配置。
  const transport =
    server.transport === 'stdio'
      ? new StdioMCPTransport({
          command: server.command,
          args: server.args,
          env: server.env,
          stderr: 'ignore',
          shell: false,
        })
      : { type: 'http' as const, url: server.url, headers: server.headers }
  return createMCPClient({ transport, maxRetries: 0, initializationOptions: { timeout: 10_000 } })
}

// 仅显示实际 Schema 的结构，不下发默认值、示例、任意 URL 或扩展字段。
function schemaStructure(value: unknown, depth = 0, budget = { nodes: 256 }): unknown {
  if (--budget.nodes < 0) return undefined
  if (typeof value === 'boolean') return value
  if (!value || typeof value !== 'object' || Array.isArray(value) || depth > 8) return undefined
  const source = value as Record<string, unknown>,
    result: Record<string, unknown> = Object.create(null)
  const types = ['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']
  if (typeof source.type === 'string' && types.includes(source.type)) result.type = source.type
  if (Array.isArray(source.type))
    result.type = source.type.filter((x) => typeof x === 'string' && types.includes(x))
  if (Array.isArray(source.required))
    result.required = source.required
      .filter((x) => typeof x === 'string' && x.length <= 128)
      .slice(0, 64)
  for (const key of ['properties'] as const) {
    const fields = source[key]
    if (key === 'properties' && fields && typeof fields === 'object' && !Array.isArray(fields))
      result[key] = Object.fromEntries(
        Object.entries(fields)
          .filter(([k]) => k.length <= 128)
          .slice(0, 64)
          .map(([k, v]) => [k, schemaStructure(v, depth + 1, budget)])
      )
  }
  for (const key of ['items', 'additionalProperties', 'not'] as const) {
    const child = schemaStructure(source[key], depth + 1, budget)
    if (child !== undefined) result[key] = child
  }
  for (const key of ['allOf', 'anyOf', 'oneOf'] as const)
    if (Array.isArray(source[key]))
      result[key] = source[key].slice(0, 16).map((item) => schemaStructure(item, depth + 1, budget))
  for (const key of [
    'minLength',
    'maxLength',
    'minimum',
    'maximum',
    'minItems',
    'maxItems',
  ] as const)
    if (typeof source[key] === 'number' && Number.isFinite(source[key])) result[key] = source[key]
  return result
}

export async function openMcp(path?: string, managed: readonly McpDefinition[] = []) {
  const original = path ? await readMcpConfig(path) : undefined
  const config = parseMcpConfig({ servers: [...(original?.config.servers ?? []), ...managed] })
  const clients: MCPClient[] = []
  const tools: ToolSet = Object.create(null)
  const servers: McpServerInfo[] = []
  const close = async () => {
    await Promise.allSettled(clients.map((c) => c.close()))
  }
  try {
    for (const server of config.servers) {
      const client = await connect(server)
      clients.push(client)
      const discovered = await client.tools()
      if (Object.keys(discovered).length > 64) throw Error('MCP 工具过多')
      const registered: McpServerInfo['tools'] = []
      for (const [name, definition] of Object.entries(discovered)) {
        const key = 'mcp_' + server.name + '_' + name
        if (!/^[A-Za-z0-9_-]{1,64}$/.test(key) || Object.hasOwn(tools, key))
          throw Error('MCP 工具名称无效或冲突')
        tools[key] = definition
        const schema = JSON.stringify(
          schemaStructure(await asSchema(definition.inputSchema).jsonSchema),
          null,
          2
        )
        registered.push({
          name: key,
          schema: schema && schema.length <= 12_000 ? schema : undefined,
        })
      }
      servers.push({ name: server.name, transport: server.transport, tools: registered })
    }
    return {
      tools,
      close,
      servers,
      // 独立短连接只执行握手与 tools/list；不调用工具，不修改正在运行的连接。
      test: async (name: string) => {
        const started = performance.now()
        let client: MCPClient | undefined
        const durationMs = () => Math.round(performance.now() - started)
        try {
          const latest = path ? await readMcpConfig(path) : undefined
          if (latest?.hash !== original?.hash)
            return { status: 'changed' as const, durationMs: durationMs() }
          // 受管定义仅来自本次启动快照；待安装/卸载文件绝不参与当前测试连接。
          const configured = config.servers.find((s) => s.name === name)
          if (!configured) return { status: 'unavailable' as const, durationMs: durationMs() }
          client = await connect(configured)
          const result = await client.listTools({ options: { timeout: 5_000 } })
          return {
            status: 'connected' as const,
            durationMs: durationMs(),
            toolCount: result.tools.length,
            hasMore: !!result.nextCursor,
          }
        } catch {
          // SDK 错误可能包含认证头、地址、命令或远端内容，不向客户端提供原始异常。
          return { status: 'failed' as const, durationMs: durationMs() }
        } finally {
          await client?.close().catch(() => {})
        }
      },
    }
  } catch (error) {
    await close()
    throw error
  }
}
