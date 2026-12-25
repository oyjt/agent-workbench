import type { CallMetric, ToolTiming, summarizeUsage } from './usage.ts'
import type { ContextChange } from './context.ts'
import type { AttachmentView } from './attachments.ts'
import type { SearchSettings, WebSource } from './search.ts'
import type { Theme } from './theme.ts'
import type { PlanItem, RunSummary, JobSummary } from './run.ts'
export type Approval = {
  id: string
  toolCallId: string
  tool: string
  input: unknown
  decision?: boolean
  key?: string
  dynamic?: boolean
}
export type Entry = {
  role: string
  text: string
  input?: unknown
  output?: unknown
  callId?: string
  messageIndex?: number
  attachments?: AttachmentView[]
  sources?: WebSource[]
}
export type MemoryItem = { id: string; text: string; createdAt: number }
export type Usage = {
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
  supportsImages?: boolean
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
export type Settings = {
  search: SearchSettings
  models: { default: string; profiles: ModelSetting[] }
  workspaces: { default: string; workspaces: WorkspaceSetting[] }
}
export type Session = SessionMeta & {
  workspaceInfo?: PublicWorkspace
  model?: PublicProfile
  readOnly?: boolean
  history: Entry[]
  resumeTools?: Approval[]
  state: { status: string; id?: string; approvals?: Approval[] }
  usage: Usage
  plan?: PlanItem[]
  runs?: RunSummary[]
  jobs?: JobSummary[]
}
export type Listing = {
  search?: SearchSettings
  profiles?: PublicProfile[]
  defaultProfile?: string
  defaultWorkspace?: string
  workspaces?: PublicWorkspace[]
  sessions: (SessionMeta & { compatible: boolean })[]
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
