import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createMCPClient, type MCPClient, type ListToolsResult } from '@ai-sdk/mcp'
import { McpCleanupError, OwnedStdioTransport } from './stdio.ts'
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
// 每个节点共享一个连接+握手+所有发现页的期限；关闭有独立上限。
const discoveryMs = 5_000
const closeMs = 1_000
const maxPages = 8
const maxTools = 64

async function connect(server: Server, signal: AbortSignal) {
  // 不接受客户端命令、URL、环境变量或头部；仅采用用户可信的服务端配置。
  const stdio = server.transport === 'stdio' ? new OwnedStdioTransport(server) : undefined
  try {
    const client = await createMCPClient({
      transport: stdio ?? {
        type: 'http',
        // 类型收窄由 stdio 分支保证。
        url: server.transport === 'http' ? server.url : '',
        headers: server.transport === 'http' ? server.headers : {},
        redirect: 'error',
        // SDK HTTP close() 的 DELETE 未提供 deadline；保留真实关闭，且只访问已配置 URL。
        fetch: async (input, init) => {
          const response = await fetch(input, {
            ...init,
            signal:
              init?.method === 'DELETE'
                ? AbortSignal.any([
                    AbortSignal.timeout(closeMs),
                    ...(init.signal ? [init.signal] : []),
                  ])
                : init?.signal,
          })
          if (init?.method === 'DELETE') await response.body?.cancel().catch(() => {})
          return response
        },
      },
      maxRetries: 0,
      initializationOptions: { signal, timeout: discoveryMs },
    })
    return { client, close: () => closeClient(client, stdio) }
  } catch (error) {
    // SDK 初始化失败时会自行关闭；再等待自有 stdio 进程完成清理（幂等）。
    await stdio?.close()
    throw error
  }
}
async function closeClient(client: MCPClient, stdio?: OwnedStdioTransport) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      client.close(),
      new Promise<void>((_, reject) => {
        timer = setTimeout(() => reject(new McpCleanupError('MCP 关闭超时')), closeMs + 200)
      }),
    ])
  } finally {
    clearTimeout(timer)
    await stdio?.close()
  }
}

class DiscoveryLimit extends Error {}
class InvalidToolName extends Error {}
async function discover(client: MCPClient, signal: AbortSignal) {
  const tools: ListToolsResult['tools'] = []
  let cursor: string | undefined
  const seen = new Set<string>(),
    names = new Set<string>()
  for (let page = 0; page < maxPages; page++) {
    signal.throwIfAborted()
    const result = await client.listTools({
      ...(cursor !== undefined ? { params: { cursor } } : {}),
      options: { signal, timeout: discoveryMs },
    })
    if (tools.length + result.tools.length > maxTools) throw new DiscoveryLimit()
    for (const definition of result.tools) {
      if (names.has(definition.name)) throw new InvalidToolName()
      names.add(definition.name)
      tools.push(definition)
    }
    cursor = result.nextCursor
    if (cursor === undefined) return client.toolsFromDefinitions({ tools })
    if (cursor.length > 4096 || seen.has(cursor)) throw new DiscoveryLimit()
    seen.add(cursor)
  }
  throw new DiscoveryLimit()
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

type NodeDiscovery = {
  info: McpServerInfo
  tools: ToolSet
  close: () => Promise<void>
}
const unavailable = (
  server: Server,
  reason: NonNullable<McpServerInfo['reason']>
): NodeDiscovery => ({
  info: {
    name: server.name,
    transport: server.transport,
    status: 'unavailable',
    reason,
    tools: [],
  },
  tools: Object.create(null),
  close: async () => {},
})
async function discoverNode(server: Server, metadataOnly = false): Promise<NodeDiscovery> {
  const signal = AbortSignal.timeout(discoveryMs)
  let connection: Awaited<ReturnType<typeof connect>> | undefined
  try {
    connection = await connect(server, signal)
    const discovered = await discover(connection.client, signal)
    const tools: ToolSet = Object.create(null)
    const registered: McpServerInfo['tools'] = []
    for (const [name, definition] of Object.entries(discovered)) {
      signal.throwIfAborted()
      const key = 'mcp_' + server.name + '_' + name
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(key)) throw new InvalidToolName()
      const schema = JSON.stringify(
        schemaStructure(await asSchema(definition.inputSchema).jsonSchema),
        null,
        2
      )
      // 目录探测连接会关闭，元数据目录绝不能执行工具或把探测连接给运行会话。
      tools[key] = metadataOnly ? { ...definition, execute: undefined } : definition
      registered.push({ name: key, schema: schema && schema.length <= 12_000 ? schema : undefined })
    }
    if (metadataOnly) await connection.close()
    return {
      info: {
        name: server.name,
        transport: server.transport,
        status: 'available',
        tools: registered,
      },
      tools,
      close: metadataOnly ? async () => {} : connection.close,
    }
  } catch (error) {
    try {
      await connection?.close()
    } catch {
      return unavailable(server, 'cleanup-failed')
    }
    // 不返回 SDK 原始异常、命令、地址、头部或远端内容。
    return unavailable(
      server,
      error instanceof McpCleanupError
        ? 'cleanup-failed'
        : signal.aborted
          ? 'timeout'
          : error instanceof DiscoveryLimit
            ? 'limit'
            : error instanceof InvalidToolName
              ? 'invalid-tools'
              : connection
                ? 'discovery-failed'
                : 'connection-failed'
    )
  }
}

type McpOpen = {
  tools: ToolSet
  servers: McpServerInfo[]
  close: () => Promise<void>
  test: (name: string) => Promise<import('@agent-workbench/protocol/search').McpTestResult>
}
type Original = Awaited<ReturnType<typeof readMcpConfig>> | undefined
async function assemble(
  path: string | undefined,
  original: Original,
  managed: readonly McpDefinition[],
  getNode: (server: Server) => Promise<NodeDiscovery>
): Promise<McpOpen> {
  const config = parseMcpConfig({ servers: [...(original?.config.servers ?? []), ...managed] })
  const managedNames = new Set(managed.map((server) => server.name))
  // 最多八个节点并行、每个共享单一发现期限，目录不会随 workspace/preset 数量累加。
  const discovered = await Promise.all(config.servers.map(getNode))
  const tools: ToolSet = Object.create(null)
  const servers: McpServerInfo[] = []
  const close = async () => {
    const results = await Promise.allSettled(discovered.map((node) => node.close()))
    for (const [i, result] of results.entries())
      if (result.status === 'rejected') console.warn('MCP 关闭未确认：' + discovered[i].info.name)
  }
  try {
    for (let i = 0; i < discovered.length; i++) {
      const node = discovered[i]
      const valid =
        node.info.status === 'available' &&
        !Object.keys(node.tools).some((name) => Object.hasOwn(tools, name))
      const result = valid
        ? node
        : node.info.status === 'available'
          ? unavailable(config.servers[i], 'invalid-tools')
          : node
      if (!valid) {
        try {
          await node.close()
        } catch {
          result.info.reason = 'cleanup-failed'
        }
        // 受管集合保持现有事务性激活保护；仅外部节点可以独立降级。
        if (managedNames.has(node.info.name)) throw Error('受管 MCP 启动失败')
      }
      Object.assign(tools, result.tools)
      servers.push(result.info)
    }
    return {
      tools,
      servers,
      close,
      // 显式诊断仍仅测试同一可信启动定义，永不激活工具。
      test: async (name) => {
        const started = performance.now()
        const durationMs = () => Math.round(performance.now() - started)
        try {
          const latest = path ? await readMcpConfig(path) : undefined
          if (latest?.hash !== original?.hash)
            return { status: 'changed', durationMs: durationMs() }
          const configured = config.servers.find((server) => server.name === name)
          if (!configured) return { status: 'unavailable', durationMs: durationMs() }
          const node = await discoverNode(configured, true)
          return node.info.status === 'available'
            ? { status: 'connected', durationMs: durationMs(), toolCount: node.info.tools.length }
            : { status: 'failed', durationMs: durationMs() }
        } catch {
          return { status: 'failed', durationMs: durationMs() }
        }
      },
    }
  } catch (error) {
    await close()
    throw error
  }
}

export async function openMcp(path?: string, managed: readonly McpDefinition[] = []) {
  const original = path ? await readMcpConfig(path) : undefined
  return assemble(path, original, managed, (server) => discoverNode(server))
}

/** Hono 生命周期内仅缓存已关闭探测的工具元数据和失败节点；实际 Run 不共享连接。 */
export class McpStartup {
  private original?: Promise<Original>
  private readonly nodes = new Map<string, Promise<NodeDiscovery>>()
  private readonly path?: string
  constructor(path?: string) {
    this.path = path
  }

  private async config() {
    this.original ??= this.path ? readMcpConfig(this.path) : Promise.resolve(undefined)
    const original = await this.original
    const latest = this.path ? await readMcpConfig(this.path) : undefined
    if (latest?.hash !== original?.hash) throw Error('MCP 启动配置已变化，请重启')
    return original
  }

  async catalog(managed: readonly McpDefinition[]) {
    return assemble(this.path, await this.config(), managed, (server) => {
      // 启动配置（含受管定义）固定，不缓存或接受浏览器提交的节点。
      const key = createHash('sha256').update(JSON.stringify(server)).digest('hex')
      let node = this.nodes.get(key)
      if (!node) {
        node = discoverNode(server, true)
        this.nodes.set(key, node)
      }
      return node
    })
  }

  async runtime(managed: readonly McpDefinition[]) {
    const original = await this.config()
    const frozen = await this.catalog(managed)
    return assemble(this.path, original, managed, async (server) => {
      const info = frozen.servers.find((node) => node.name === server.name)
      // 启动失败的节点直到明确重启均不加入运行工具，也不自动重试。
      if (info?.status === 'unavailable') return unavailable(server, info.reason!)
      return discoverNode(server)
    })
  }
}
