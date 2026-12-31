import { z } from 'zod'

export const searchModeSchema = z.enum(['auto', 'on', 'off'])
export type SearchMode = z.infer<typeof searchModeSchema>
// 原生模型搜索授权与逐轮默认模式；不再维护独立搜索服务地址或密钥。
export const searchSettingsSchema = z
  .object({
    provider: z.enum(['none', 'native']),
    mode: searchModeSchema,
  })
  .strict()
export type SearchSettings = z.infer<typeof searchSettingsSchema>
export const webSourceSchema = z
  .object({
    url: z
      .string()
      .max(4096)
      .refine((v) => {
        try {
          const url = new URL(v)
          return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password
        } catch {
          return false
        }
      }),
    title: z.string().max(500),
    snippet: z.string().max(1200).optional(),
  })
  .strict()
export type WebSource = z.infer<typeof webSourceSchema>
export type ToolSource = {
  sourceKind: 'builtin' | 'workspace' | 'skill' | 'mcp' | 'plugin' | 'provider' | 'runtime'
  sourceId: string
}
export type ToolInfo = ToolSource & {
  availability:
    | 'registered'
    | 'probe-only'
    | 'run-bound'
    | 'provider-native'
    | 'request-parameter'
    | 'disabled'
  enabled: boolean
  schema?: string
  name: string
  description: string
  permission: 'allow' | 'ask' | 'deny'
  deferred: boolean
}

/** 启动时 MCP 的真实可用状态及工具结构快照，不含连接地址、命令或认证参数。 */
export type McpServerInfo = {
  name: string
  transport: 'stdio' | 'http'
  status: 'available' | 'unavailable'
  reason?:
    | 'timeout'
    | 'limit'
    | 'invalid-tools'
    | 'discovery-failed'
    | 'connection-failed'
    | 'cleanup-failed'
  tools: { name: string; schema?: string }[]
}
export type McpTestResult = {
  status: 'connected' | 'failed' | 'changed' | 'unavailable'
  durationMs: number
  toolCount?: number
  hasMore?: boolean
}
export type SkillInfo = { name: string; description?: string; valid: boolean }
export type ManagementInfo = { mcp: McpServerInfo[]; skills: SkillInfo[] }

/** 受管安装与当前会话工具目录分离；安装仅暂存，重启才可能启用。 */
export type InstallationEntry = {
  kind: 'mcp' | 'skill'
  name: string
  digest: string
  source: string
  active: boolean
  installed: boolean
  transport?: 'stdio' | 'http'
  description?: string
  endpoint?: string
}
export type InstallationState = {
  revision: string
  restartRequired: boolean
  manifestConfigured: boolean
  activationError?: string
  manifestError?: string
  mcp: InstallationEntry[]
  skills: InstallationEntry[]
  candidates: InstallationEntry[]
}
export type SkillInstallPreview = InstallationEntry & { content: string }
const installName = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/)
const installDigest = z.string().regex(/^[a-f0-9]{64}$/)
const installBase = {
  name: installName,
  digest: installDigest,
  revision: installDigest,
  confirmed: z.literal(true),
}
export const installationChangeSchema = z.union([
  z
    .object({ ...installBase, kind: z.literal('mcp'), action: z.enum(['install', 'uninstall']) })
    .strict(),
  z
    .object({
      ...installBase,
      kind: z.literal('skill'),
      action: z.literal('install'),
      content: z.string().min(1).max(32_000),
    })
    .strict(),
  z.object({ ...installBase, kind: z.literal('skill'), action: z.literal('uninstall') }).strict(),
])
export type InstallationChange = z.infer<typeof installationChangeSchema>
