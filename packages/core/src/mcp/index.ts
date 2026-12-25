import { readFile } from 'node:fs/promises'
import { createMCPClient, type MCPClient } from '@ai-sdk/mcp'
import { StdioMCPTransport } from '@ai-sdk/mcp/mcp-stdio'
import type { ToolSet } from 'ai'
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

export async function openMcp(path: string) {
  const raw = await readFile(path, 'utf8')
  if (raw.length > 64_000) throw Error('MCP 配置过大')
  const config = configSchema.parse(JSON.parse(raw))
  if (new Set(config.servers.map((s) => s.name)).size !== config.servers.length)
    throw Error('MCP 服务名称重复')
  const clients: MCPClient[] = []
  const tools: ToolSet = Object.create(null)
  const close = async () => {
    await Promise.allSettled(clients.map((c) => c.close()))
  }
  try {
    for (const server of config.servers) {
      // stdio 仅从用户明确配置启动，不由模型选择命令；SDK 仅继承系统基础变量。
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
      const client = await createMCPClient({
        transport,
        maxRetries: 0,
        initializationOptions: { timeout: 10_000 },
      })
      clients.push(client)
      const discovered = await client.tools()
      if (Object.keys(discovered).length > 64) throw Error('MCP 工具过多')
      for (const [name, definition] of Object.entries(discovered)) {
        const key = 'mcp_' + server.name + '_' + name
        if (!/^[A-Za-z0-9_-]{1,64}$/.test(key) || Object.hasOwn(tools, key))
          throw Error('MCP 工具名称无效或冲突')
        tools[key] = definition
      }
    }
    return { tools, close }
  } catch (error) {
    await close()
    throw error
  }
}
