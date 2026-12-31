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

export const mcpReferenceSchema = z
  .object({
    server: z.string().regex(/^[a-z][a-z0-9_-]{0,19}$/),
    kind: z.enum(['resource', 'prompt']),
    id: z.string().regex(/^[a-f0-9]{64}$/),
    arguments: z.record(z.string().min(1).max(100), z.string().max(2000)).optional(),
    confirmed: z.literal(true).optional(),
  })
  .strict()
  .refine(
    (v) => !v.arguments || (v.kind === 'prompt' && Object.keys(v.arguments).length <= 12),
    'MCP 引用参数无效'
  )
export type McpReference = z.infer<typeof mcpReferenceSchema>
export type McpReferenceItem = {
  id: string
  kind: 'resource' | 'prompt'
  name: string
  arguments?: Array<{ name: string; required: boolean }>
  manualAllowed?: boolean
}
export type McpReferenceSnapshot = {
  reference: Omit<McpReference, 'arguments'>
  name: string
  text: string
  size: number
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
    | 'authorization-required'
  tools: { name: string; schema?: string }[]
  capabilities?: { tools: boolean; resources: boolean; prompts: boolean }
  references?: McpReferenceItem[]
  workspace?: string
  oauth?: boolean
}
export type McpTestResult = {
  status: 'connected' | 'failed' | 'changed' | 'unavailable'
  durationMs: number
  toolCount?: number
  resourceCount?: number
  promptCount?: number
  hasMore?: boolean
}
export const skillReferenceSchema = z
  .object({
    name: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
    digest: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict()
export type SkillReference = z.infer<typeof skillReferenceSchema>
export const skillFileSchema = z
  .object({
    path: z.string().min(1).max(240),
    data: z
      .string()
      .max(44_000)
      .regex(/^[A-Za-z0-9+/]*={0,2}$/),
  })
  .strict()
export type SkillFile = z.infer<typeof skillFileSchema>
export const skillSourceSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('local') }).strict(),
  z
    .object({
      kind: z.literal('github'),
      repository: z
        .string()
        .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/)
        .max(150),
      commit: z.string().regex(/^[a-f0-9]{40}$/),
      path: z.string().max(240),
    })
    .strict(),
  z
    .object({
      kind: z.literal('skillhub'),
      slug: z.string().regex(/^[a-zA-Z0-9_-]{1,120}$/),
      namespace: z.string().regex(/^[a-zA-Z0-9_-]{1,120}$/),
      version: z.string().regex(/^[a-zA-Z0-9_.+-]{1,80}$/),
      keyId: z.string().max(120),
      contentHash: z.string().regex(/^[a-f0-9]{64}$/),
    })
    .strict(),
])
export type SkillSource = z.infer<typeof skillSourceSchema>
export const skillRemoteSchema = z.union([
  skillSourceSchema.options[1],
  z
    .object({
      kind: z.literal('skillhub'),
      slug: z.string().regex(/^[a-zA-Z0-9_-]{1,120}$/),
      namespace: z.string().regex(/^[a-zA-Z0-9_-]{1,120}$/),
      version: z.string().regex(/^[a-zA-Z0-9_.+-]{1,80}$/),
    })
    .strict(),
])
export type SkillRemote = z.infer<typeof skillRemoteSchema>
export type SkillFileInfo = {
  path: string
  size: number
  sha256: string
  readable: boolean
  executable: false
}
export type SkillInfo = {
  name: string
  description?: string
  valid: boolean
  digest?: string
  size?: number
  files?: SkillFileInfo[]
  source?: SkillSource
  scope?: 'directory' | 'project' | 'managed' | 'plugin'
  manualAllowed?: boolean
  plugin?: string
}
export type SkillDiscovery = {
  name: string
  source: 'skills.sh' | 'skillhub'
  description?: string
  repository?: string
  slug?: string
  namespace?: string
  version?: string
}
export type SkillCommand = {
  id: string
  description: string
  skill: SkillReference
  plugin?: string
}
/** Both clients preserve the user's task text verbatim; commands never interpret shell syntax. */
export function resolveSkillCommand(commands: readonly SkillCommand[], input: string) {
  const match = /^\/([a-z0-9_-]+)\s+([\s\S]+)$/.exec(input)
  const command = match && commands.find((c) => c.id === match[1])
  return command && match[2].trim() ? { command, task: match[2] } : undefined
}
export type ManagementInfo = {
  mcp: McpServerInfo[]
  skills: SkillInfo[]
  commands?: SkillCommand[]
}

export const pluginSourceSchema = z.union([
  skillSourceSchema.options[0],
  skillSourceSchema.options[1],
])
export type PluginSource = z.infer<typeof pluginSourceSchema>
export type PluginSummary = {
  version: string
  compatibility: '1'
  permissions: string[]
  skills: string[]
  mcp: { name: string; digest: string; transport?: 'stdio' | 'http'; endpoint?: string }[]
  commands: { id: string; description: string; skill: string }[]
  audit: boolean
  source: PluginSource
}
export type PluginInstallPreview = InstallationEntry & {
  token: string
  previousDigest?: string
  content: string
}

/** 受管安装与当前会话工具目录分离；安装仅暂存，重启才可能启用。 */
export type InstallationEntry = {
  kind: 'mcp' | 'skill' | 'plugin'
  name: string
  digest: string
  source: string
  active: boolean
  installed: boolean
  transport?: 'stdio' | 'http'
  description?: string
  endpoint?: string
  enabled?: boolean
  skillSource?: SkillSource
  workspace?: string
  mcpRegistry?: { name: string; version: string }
  files?: SkillFileInfo[]
  plugin?: PluginSummary
}
export type InstallationState = {
  revision: string
  restartRequired: boolean
  manifestConfigured: boolean
  activationError?: string
  manifestError?: string
  mcp: InstallationEntry[]
  skills: InstallationEntry[]
  plugins?: InstallationEntry[]
  candidates: InstallationEntry[]
}
export type SkillInstallPreview = InstallationEntry & {
  content: string
  token?: string
  previousDigest?: string
}
const installName = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/)
const installDigest = z.string().regex(/^[a-f0-9]{64}$/)
const installBase = {
  name: installName,
  digest: installDigest,
  revision: installDigest,
  confirmed: z.literal(true),
}
export type McpRegistryCandidate = {
  id: string
  name: string
  version: string
  description: string
  endpoint?: string
  installable: boolean
}
export type McpRegistryPage = { servers: McpRegistryCandidate[]; cursor?: string }
export type McpInstallPreview = InstallationEntry & { token: string }
export const installationChangeSchema = z.union([
  z
    .object({
      ...installBase,
      kind: z.literal('plugin'),
      action: z.enum(['install', 'update']),
      token: z.uuid(),
      previousDigest: installDigest.optional(),
      mcpConfirmed: z.literal(true).optional(),
    })
    .strict(),
  z
    .object({
      ...installBase,
      kind: z.literal('plugin'),
      action: z.enum(['enable', 'disable', 'uninstall']),
      mcpConfirmed: z.literal(true).optional(),
    })
    .strict(),
  z
    .object({
      ...installBase,
      kind: z.literal('mcp'),
      action: z.literal('install'),
      token: z.uuid(),
    })
    .strict(),
  z
    .object({
      ...installBase,
      kind: z.literal('mcp'),
      action: z.enum(['install', 'uninstall', 'enable', 'disable']),
    })
    .strict(),
  z
    .object({
      ...installBase,
      kind: z.literal('skill'),
      action: z.literal('install'),
      content: z.string().min(1).max(32_000),
    })
    .strict(),
  z
    .object({
      ...installBase,
      kind: z.literal('skill'),
      action: z.enum(['uninstall', 'enable', 'disable']),
    })
    .strict(),
  z
    .object({
      ...installBase,
      kind: z.literal('skill'),
      action: z.enum(['install', 'update']),
      token: z.uuid(),
      previousDigest: installDigest.optional(),
    })
    .strict(),
])
export type InstallationChange = z.infer<typeof installationChangeSchema>
