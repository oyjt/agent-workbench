import { z } from 'zod'
import type { CallMetric, ToolTiming, summarizeUsage } from './usage.ts'
import type {
  ContextChange,
  RequestContextEstimate,
  ContextProjection,
  ContextSettings,
} from './context.ts'
import type { AttachmentView } from './attachments.ts'
import type { SearchSettings, WebSource } from './search.ts'
import type { Theme } from './theme.ts'
import type {
  PlanItem,
  RunSummary,
  JobSummary,
  RunPauseReason,
  RunBudgetReason,
  ContinuationMetadata,
  RunActivity,
} from './run.ts'
export const reasoningEffortSchema = z.enum([
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
])
export type ReasoningEffort = z.infer<typeof reasoningEffortSchema>
export const reasoningCapabilitySchema = z
  .object({
    style: z.enum(['sdk', 'deepseek']),
    levels: z.array(reasoningEffortSchema).min(1).max(7),
  })
  .strict()
  .refine(
    (v) =>
      new Set(v.levels).size === v.levels.length &&
      (v.style !== 'deepseek' ||
        v.levels.every((level) => ['none', 'high', 'max'].includes(level))),
    '推理档位重复或不符合 DeepSeek 协议'
  )
export type ReasoningCapability = z.infer<typeof reasoningCapabilitySchema>
export const chatModeSchema = z.enum(['agent', 'chat'])
export type ChatMode = z.infer<typeof chatModeSchema>
export const turnOptionsSchema = z
  .object({
    chatMode: chatModeSchema.default('agent'),
    reasoning: reasoningEffortSchema.optional(),
  })
  .strict()
export type TurnOptions = z.infer<typeof turnOptionsSchema>
export type FileChangeProposal = {
  path: string
  operation: 'create' | 'replace'
  beforeSha: string | null
  afterSha: string
  changed: boolean
  added: number | null
  removed: number | null
  diff: string | null
}
export type FileChange = {
  run: string
  approvalId: string
  callId: string
  proposal: FileChangeProposal | null
  status:
    | 'proposed'
    | 'approved'
    | 'applied'
    | 'no-change'
    | 'rejected'
    | 'stale'
    | 'unavailable'
    | 'uncertain'
    | 'abandoned'
}
export type Approval = {
  id: string
  toolCallId: string
  tool: string
  input: unknown
  decision?: boolean
  key?: string
  dynamic?: boolean
  fileChange?: FileChange
}
export type Entry = {
  role: string
  text: string
  input?: unknown
  output?: unknown
  /** 较大的历史结果按会话与内容绑定游标延迟读取。 */
  outputRef?: string
  outputBytes?: number
  callId?: string
  messageIndex?: number
  attachments?: AttachmentView[]
  sources?: WebSource[]
  durationMs?: number
  reasoningState?: 'streaming' | 'done'
  toolState?: string
  toolName?: string
  /** 官方 SDK 为当前文字实际标注的来源 URL，不由模型自由输出生成。 */
  citationUrls?: string[]
  showSources?: boolean
}
export type HistoryPageInfo = {
  start: number
  end: number
  total: number
  previous?: string
  next?: string
  matchIndex?: number
  lastAnswerIndex: number
  lastUserMessageIndex?: number
  hasAttachments: boolean
}
export type HistoryPage = HistoryPageInfo & { entries: Entry[] }
export type MemorySuggestion = {
  text: string
  excerpt: string
  messageIndex: number
  sourceHash: string
}
export type MemoryItem = {
  id: string
  text: string
  createdAt: number
  updatedAt: number
  version: number
  scope: 'configuration'
  source: { kind: 'user' | 'suggestion'; session?: string; title?: string; messageIndex?: number }
  lastEdited?: { session: string; title?: string }
}
export type Usage = {
  context?: RequestContextEstimate
  projection?: ContextProjection
  session: ReturnType<typeof summarizeUsage>
  turn: ReturnType<typeof summarizeUsage>
  calls: CallMetric[]
  toolTimings?: ToolTiming[]
  compactions: (ContextChange & { id: number; createdAt: number })[]
}
export type PublicProfile = {
  id: string
  label: string
  provider: string
  model: string
  available: boolean
  contextWindow: number | null
  supportsImages?: boolean
  reasoning?: ReasoningCapability
  nativeSearch?: boolean
  switchKey?: string
}
export type SessionMeta = {
  id: string
  title: string
  pinned: boolean
  archived: boolean
  created: number
  updated: number
  parentSession?: string
  parentMessage?: number
  profile?: string
  workspace?: string
  preset?: PresetId
}
/** 与原始会话历史分离的有限关系视图；不返回权限哈希、聊天内容或执行账本。 */
export type SessionBranchNode = {
  id: string
  title: string
  parentSession?: string
  parentMessage?: number
  created: number
  archived: boolean
  readOnly: boolean
  profile?: string
  model?: string
  modelLabel?: string
  provider?: PublicProfile['provider']
}
export type SessionLineage = {
  requested: string
  root?: string
  top: string
  missingParent?: string
  cycle: boolean
  truncated: boolean
  nodes: SessionBranchNode[]
}
export type Transcript = {
  version: 1
  title: string
  messages: { role: 'user' | 'assistant'; text: string }[]
}
export type PublicWorkspace = {
  id: string
  label: string
  root: string | null
  mode: 'off' | 'read-only' | 'edit'
  isolation?: 'trusted' | 'bubblewrap'
}
export type ModelSetting = {
  id: string
  label: string
  provider: 'openai' | 'openai-responses' | 'anthropic' | 'compatible' | 'google'
  model: string
  baseURL?: string
  apiKeyEnv?: string
  contextWindow?: number
  maxOutputTokens?: number | null
  supportsImages?: boolean
  reasoning?: ReasoningCapability
}
export const diagnosticProbeSchema = z.enum([
  'connection',
  'streaming',
  'tools',
  'reasoning',
  'vision',
  'structured',
  'native-search',
])
export type DiagnosticProbe = z.infer<typeof diagnosticProbeSchema>
export const diagnosticRequestSchema = z
  .object({
    confirmed: z.literal(true),
    revision: z.uuid(),
    probes: z
      .array(diagnosticProbeSchema)
      .min(1)
      .max(7)
      .refine((v) => new Set(v).size === v.length),
  })
  .strict()
export type DiagnosticStatus = 'verified' | 'unknown' | 'error' | 'not-run' | 'blocked'
export type DiagnosticResult = {
  profile: string
  rows: {
    probe: DiagnosticProbe | 'usage'
    declaration: 'declared' | 'undeclared' | 'protocol-candidate'
    status: DiagnosticStatus
    detail: string
    elapsedMs?: number
  }[]
  requests: number
  elapsedMs: number
  usage: {
    reportedCalls: number
    inputTokens: number | null
    outputTokens: number | null
    totalTokens: number | null
  }
}
export type WorkspaceSetting = {
  id: string
  label: string
  root?: string
  mode: PublicWorkspace['mode']
  isolation?: 'trusted' | 'bubblewrap'
  trustCommands?: boolean
  commands?: Record<string, string[]>
}
export const presetIdSchema = z.enum(['general', 'coding', 'research', 'planning'])
export type PresetId = z.infer<typeof presetIdSchema>
const presetNames = z
  .array(z.string().trim().min(1).max(128))
  .max(128)
  .refine((v) => new Set(v).size === v.length)
export const presetCustomizationSchema = z
  .object({
    prompt: z.string().trim().max(8000).optional(),
    profile: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,64}$/)
      .optional(),
    skills: presetNames.optional(),
    tools: presetNames.optional(),
    steps: z.int().min(1).max(32).optional(),
    output: z.int().min(64).max(1000000).optional(),
    tokens: z.int().min(1).max(10000000).optional(),
    timeout: z.int().min(1000).max(900000).optional(),
  })
  .strict()
export type PresetCustomization = z.infer<typeof presetCustomizationSchema>
export const presetSettingsSchema = z.partialRecord(presetIdSchema, presetCustomizationSchema)
export type PresetSettings = z.infer<typeof presetSettingsSchema>
export type PresetOption = { id: PresetId; name: string; profile?: string }
export type Settings = {
  diagnosticRevision?: string
  presets?: PresetSettings
  presetOptions?: PresetOption[]
  search: SearchSettings
  context: ContextSettings
  models: { default: string; profiles: ModelSetting[] }
  workspaces: { default: string; workspaces: WorkspaceSetting[] }
}
export type Session = SessionMeta & {
  workspaceInfo?: PublicWorkspace
  model?: PublicProfile
  readOnly?: boolean
  canSwitchModel?: boolean
  history: Entry[]
  historyPage?: HistoryPageInfo
  resumeTools?: Approval[]
  state: {
    status: string
    id?: string
    approvals?: Approval[]
    truncated?: boolean
    reason?: RunPauseReason
    budgetReason?: RunBudgetReason
    autoContinuation?: ContinuationMetadata['continuation']
    completionRepair?: { run: string; count: 1; max: 1 }
    activity?: RunActivity
  }
  responseVersions?: { sessions: string[]; origin: { session: string; messageIndex: number } }
  usage: Usage
  plan?: PlanItem[]
  runs?: RunSummary[]
  jobs?: JobSummary[]
  fileChangeCount?: number
  gitReviewCount?: number
}
/** 原始 UTF-16 文本边界，仅作为安全文本高亮，不解释 HTML。 */
export type SearchRange = { start: number; end: number }
export type SessionSearchMatch = {
  titleRanges: SearchRange[]
  message?: {
    text: string
    ranges: SearchRange[]
    leading: boolean
    trailing: boolean
    role: 'user' | 'assistant'
    locator: string
  }
}
export type Listing = {
  search?: SearchSettings
  profiles?: PublicProfile[]
  defaultProfile?: string
  defaultWorkspace?: string
  defaultPreset?: PresetId
  presets?: PresetOption[]
  workspaces?: PublicWorkspace[]
  sessions: (SessionMeta & { compatible: boolean; searchMatch?: SessionSearchMatch })[]
  model: { id: string; provider: string }
  harness?: {
    preset: string
    workspace?: { root: string; mode: 'read-only' | 'edit' }
    ids?: string[]
    commands?: string[]
    themes?: Theme[]
    ui?: { id: string; text: string }[]
  }
}
