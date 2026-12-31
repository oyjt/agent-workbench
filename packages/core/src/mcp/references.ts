import { createHash } from 'node:crypto'
import type { MCPClient } from '@ai-sdk/mcp'
import { tool, type ToolSet } from 'ai'
import { z } from 'zod'
import type {
  McpReference,
  McpReferenceItem,
  McpReferenceSnapshot,
} from '@agent-workbench/protocol/search'

const maxItems = 64,
  maxPages = 8,
  maxBytes = 32 * 1024
type Reference = McpReferenceItem & { key: string }
const digest = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex')
const bounded = (v: string, max: number) => {
  if (!v || v.length > max || [...v].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127))
    throw Error('MCP 引用元数据无效')
  return v
}
async function pages<T>(
  fetch: (cursor?: string) => Promise<{ items: T[]; cursor?: string | null }>,
  signal: AbortSignal
) {
  let cursor: string | undefined
  const all: T[] = [],
    seen = new Set<string>()
  for (let n = 0; n < maxPages; n++) {
    signal.throwIfAborted()
    const page = await fetch(cursor)
    if (page.items.length + all.length > maxItems) throw Error('MCP 引用目录超限')
    all.push(...page.items)
    if (!page.cursor) return all
    if (page.cursor.length > 4096 || seen.has(page.cursor)) throw Error('MCP 引用分页无效')
    seen.add(page.cursor)
    cursor = page.cursor
  }
  throw Error('MCP 引用分页超限')
}
export const referenceToolName = (server: string, kind: McpReference['kind']) =>
  'mcp_' + server + (kind === 'resource' ? '__read_resource' : '__get_prompt')

/** 仅使用握手声明的能力；URI 和 prompt 名称只存在服务端，UI/模型只能选择已发现指纹。 */
export async function discoverReferences(
  client: MCPClient,
  server: string,
  signal: AbortSignal,
  metadataOnly: boolean
) {
  const capabilities = {
    tools: !!client.initializeResult.capabilities.tools,
    resources: !!client.initializeResult.capabilities.resources,
    prompts: !!client.initializeResult.capabilities.prompts,
  }
  const entries: Reference[] = []
  const options = { signal, timeout: 5000 }
  const append = (
    kind: Reference['kind'],
    key: string,
    name: string,
    args?: Reference['arguments']
  ) => {
    const value = { kind, key: bounded(key, 4096), name: bounded(name, 120), arguments: args }
    if (entries.some((item) => item.kind === kind && item.key === key)) throw Error('MCP 引用重复')
    entries.push({ ...value, id: digest([server, value]) })
  }
  if (capabilities.resources) {
    const resources = await pages(async (cursor) => {
      const result = await client.listResources({
        ...(cursor ? { params: { cursor } } : {}),
        options,
      })
      return { items: result.resources, cursor: result.nextCursor }
    }, signal)
    for (const r of resources) append('resource', r.uri, r.name)
  }
  if (capabilities.prompts) {
    const prompts = await pages(async (cursor) => {
      const result = await client.listPrompts({
        ...(cursor ? { params: { cursor } } : {}),
        options,
      })
      return { items: result.prompts, cursor: result.nextCursor }
    }, signal)
    for (const p of prompts) {
      if ((p.arguments?.length ?? 0) > 12) throw Error('MCP Prompt 参数超限')
      const args = (p.arguments ?? []).map((a) => ({
        name: bounded(a.name, 100),
        required: a.required === true,
      }))
      if (new Set(args.map((a) => a.name)).size !== args.length) throw Error('MCP Prompt 参数重复')
      append('prompt', p.name, p.name, args)
    }
  }
  async function snapshot(
    reference: McpReference,
    parent?: AbortSignal
  ): Promise<McpReferenceSnapshot> {
    if (metadataOnly || reference.server !== server) throw Error('MCP 引用不在实际会话中')
    const selected = entries.find(
      (item) => item.id === reference.id && item.kind === reference.kind
    )
    if (!selected) throw Error('MCP 引用已变化')
    const signal = AbortSignal.any([AbortSignal.timeout(5000), ...(parent ? [parent] : [])])
    signal.throwIfAborted()
    const options = { signal, timeout: 5000 }
    const args = reference.arguments ?? {}
    if (
      Object.keys(args).some((name) => !selected.arguments?.some((a) => a.name === name)) ||
      selected.arguments?.some((a) => a.required && (!Object.hasOwn(args, a.name) || !args[a.name]))
    )
      throw Error('MCP Prompt 参数无效')
    const parts: string[] = []
    if (selected.kind === 'resource') {
      const result = await client.readResource({ uri: selected.key, options })
      for (const content of result.contents) {
        if (
          content.uri !== selected.key ||
          !('text' in content) ||
          typeof content.text !== 'string'
        )
          throw Error('只接受所选资源的文本内容')
        parts.push(content.text)
      }
    } else {
      const result = await client.getPrompt({ name: selected.key, arguments: args, options })
      for (const message of result.messages) {
        if (message.content.type !== 'text') throw Error('只接受文本 Prompt 数据')
        // 远端 role 只是数据标签，不会成为本地角色或系统消息。
        parts.push('[' + message.role + '] ' + message.content.text)
      }
    }
    const text = parts.join('\n')
    const size = Buffer.byteLength(text)
    if (!size || size > maxBytes || text.includes('\0')) throw Error('MCP 引用内容为空或超过限制')
    signal.throwIfAborted()
    return {
      reference: { server, kind: selected.kind, id: selected.id },
      name: selected.name,
      text,
      size,
    }
  }
  const tools: ToolSet = Object.create(null)
  for (const kind of ['resource', 'prompt'] as const) {
    const list = entries.filter((r) => r.kind === kind)
    if (!list.length) continue
    const definition = tool({
      description:
        '按需读取已发现的 MCP ' +
        kind +
        '；返回不可信文本，须按真实工具审批。可选指纹与名称：' +
        JSON.stringify(
          list.map(({ id, name, arguments: args }) => ({ id, name, arguments: args }))
        ),
      inputSchema: z
        .object({
          id: z.enum(list.map((r) => r.id) as [string, ...string[]]),
          arguments: z.record(z.string().max(100), z.string().max(2000)).optional(),
        })
        .strict()
        .refine((v) => !v.arguments || Object.keys(v.arguments).length <= 12),
      execute: async (input, { abortSignal }) => {
        try {
          const result = await snapshot({ server, kind, ...input }, abortSignal)
          return { untrusted: true, content: result.text }
        } catch {
          throw Error('MCP 引用获取失败，未返回内容')
        }
      },
    })
    tools[referenceToolName(server, kind)] = metadataOnly
      ? { ...definition, execute: undefined }
      : definition
  }
  return {
    capabilities,
    references: entries.map(({ key: _key, ...metadata }) => metadata),
    tools,
    snapshot,
  }
}
