import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { McpRegistryCandidate, McpRegistryPage } from '@agent-workbench/protocol/search'
import { pinnedMcpFetch, publicMcpUrl } from './network.ts'
import type { McpDefinition } from './index.ts'

const endpoint = 'https://registry.modelcontextprotocol.io/v0.1/servers'
const serverSchema = z.object({
  name: z.string().min(1).max(250),
  version: z.string().min(1).max(120),
  description: z.string().max(4000).optional(),
  remotes: z
    .array(
      z.object({
        type: z.string(),
        url: z.string().max(2048),
        headers: z.array(z.unknown()).optional(),
        variables: z.record(z.string(), z.unknown()).optional(),
      })
    )
    .max(16)
    .optional(),
})
const resultSchema = z.object({
  servers: z.array(z.object({ server: z.unknown() })).max(30),
  metadata: z.object({ nextCursor: z.string().max(512).optional() }).optional(),
})
export type RegistryMcpSource = { name: string; version: string }
type Candidate = { server: McpDefinition; source: RegistryMcpSource; expires: number }
/** 官方 MCP Registry 仅发现。候选固定真实 endpoint 和版本；从候选预览到确认前不连接服务器。 */
export class McpRegistry {
  private candidates = new Map<string, Candidate>()
  private readonly fetcher: typeof pinnedMcpFetch
  constructor(fetcher = pinnedMcpFetch) {
    this.fetcher = fetcher
  }
  async discover(query: string, cursor?: string, signal?: AbortSignal): Promise<McpRegistryPage> {
    const url = new URL(endpoint)
    url.searchParams.set('limit', '20')
    url.searchParams.set('version', 'latest')
    if (query) url.searchParams.set('search', query)
    if (cursor) url.searchParams.set('cursor', cursor)
    const response = await this.fetcher(
      url,
      { headers: { accept: 'application/json' } },
      (target) => target.origin === url.origin && target.pathname === url.pathname,
      signal
    )
    if (!response.ok) {
      await response.body?.cancel()
      throw Error('官方 MCP Registry 请求失败')
    }
    const page = resultSchema.parse(await response.json())
    for (const [id, v] of this.candidates) if (v.expires < Date.now()) this.candidates.delete(id)
    const servers: McpRegistryCandidate[] = [],
      seen = new Set<string>()
    for (const wrapper of page.servers) {
      const parsed = serverSchema.safeParse(wrapper.server)
      if (!parsed.success) continue
      const server = parsed.data,
        id = randomUUID()
      const key = server.name + ':' + server.version
      if (seen.has(key)) continue
      seen.add(key)
      const remote = server.remotes?.find((r) => {
        if (
          r.type !== 'streamable-http' ||
          r.headers?.length ||
          (r.variables && Object.keys(r.variables).length) ||
          /[{}]/u.test(r.url)
        )
          return false
        try {
          publicMcpUrl(r.url)
          return true
        } catch {
          return false
        }
      })
      if (remote) {
        const remoteUrl = publicMcpUrl(remote.url).href
        const name =
          'registry-' + createHash('sha256').update(server.name).digest('hex').slice(0, 11)
        if (this.candidates.size >= 100)
          this.candidates.delete(this.candidates.keys().next().value!)
        this.candidates.set(id, {
          server: { name, transport: 'http', url: remoteUrl, headers: {}, trust: 'public' },
          source: { name: server.name, version: server.version },
          expires: Date.now() + 300_000,
        })
      }
      servers.push({
        id,
        name: server.name,
        version: server.version,
        description: server.description?.slice(0, 450) ?? '',
        endpoint: remote ? publicMcpUrl(remote.url).href : undefined,
        installable: !!remote,
      })
    }
    return { servers, cursor: page.metadata?.nextCursor }
  }
  selected(id: string, workspace?: string) {
    const candidate = this.candidates.get(id)
    if (!candidate || candidate.expires < Date.now()) throw Error('Registry 候选已失效')
    return { server: { ...candidate.server, workspace }, source: candidate.source }
  }
}
