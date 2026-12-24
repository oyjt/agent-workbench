import { readFile } from 'node:fs/promises'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { jsonSchema } from 'ai'
import { Ajv } from 'ajv'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { z } from 'zod'
import type { ToolRegistry } from './tools.ts'

const configSchema = z.object({
  servers: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,19}$/), z.object({
    command: z.string().min(1),
    args: z.array(z.string()).max(32).default([]),
    env: z.record(z.string(), z.string()).default({}),
  }).strict()),
}).strict()

// 配置文件由用户显式指定。MCP 子进程具有宿主权限，不能作为沙箱。
export async function connectMcp(registry: ToolRegistry, path: string) {
  const raw = await readFile(path, 'utf8')
  if (raw.length > 64_000) throw Error('MCP 配置过大')
  const config = configSchema.parse(JSON.parse(raw))
  if (Object.keys(config.servers).length > 8) throw Error('MCP 服务数量过多')
  const clients: Client[] = []
  const ajv = new Ajv({ strict: true })
  const ajv2020 = new Ajv2020({ strict: true })
  const close = async () => { await Promise.allSettled(clients.map(c => c.close())) }
  try {
    for (const [name, server] of Object.entries(config.servers)) {
      const transport = new StdioClientTransport({ ...server, stderr: 'ignore' })
      const client = new Client({ name: 'agent-workbench', version: '0.3.0' })
      clients.push(client)
      await client.connect(transport, { timeout: 10_000 })
      let cursor: string | undefined
      let count = 0
      do {
        const page = await client.listTools(cursor ? { cursor } : undefined, { timeout: 10_000 })
        for (const t of page.tools) {
          if (++count > 64) throw Error('MCP 工具数量过多')
          if (!/^[a-z][a-z0-9_]{0,35}$/.test(t.name) || JSON.stringify(t.inputSchema).length > 32_000) continue
          const schema = t.inputSchema
          const version = schema['$schema']
          const validate = (typeof version === 'string' && version.includes('2020-12') ? ajv2020 : ajv).compile(schema)
          registry.registerExternal('mcp_' + name + '_' + t.name, {
            description: (t.description || t.name).slice(0, 2000),
            inputSchema: jsonSchema(schema as Parameters<typeof jsonSchema>[0]),
            parse: input => validate(input) ? { success: true, data: input } : { success: false },
            execute: async (input, signal) => {
              const result = await client.callTool({ name: t.name, arguments: input as Record<string, unknown> }, undefined, { signal, timeout: 30_000 })
              if (result.isError) throw Error('MCP 工具返回错误')
              // 初期仅传递文本和结构化结果；不自动访问 MCP 返回的 URI。
              return { content: 'content' in result && Array.isArray(result.content) ? result.content.filter((item: {type: string}) => item.type === 'text') : [], structuredContent: result.structuredContent }
            },
          })
        }
        cursor = page.nextCursor
      } while (cursor)
    }
    return close
  } catch (error) {
    await close()
    throw error
  }
}
