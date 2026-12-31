import type { McpReference, McpReferenceItem, SkillInfo } from '@agent-workbench/protocol/search'
import { contextNoReduction, contextNextStep } from '@agent-workbench/protocol/context'
import { Textarea } from './components/ui/textarea.tsx'
import { SelectField, SelectOption } from './components/ui/select-field.tsx'
import type { PresetId } from '@agent-workbench/protocol/api'
import { createRoot } from 'react-dom/client'
import { useEffect, useLayoutEffect, useRef, useState, useCallback } from 'react'
import { DefaultChatTransport, readUIMessageStream, type UIMessage } from 'ai/ui'
import type { UIMessageChunk } from 'ai'
import {
  PanelLeft,
  ChevronDown,
  ArrowDown,
  ArrowUp,
  ListTree,
  GitBranch,
  ListTodo,
  Files,
  Square,
  Play,
  X,
  Globe,
  MessageSquarePlus,
  LoaderCircle,
  Sparkles,
  MessageCircle,
  BrainCircuit,
  Cpu,
} from 'lucide-react'
import { Popover, PopoverTrigger, PopoverContent } from './components/ui/popover.tsx'
import { useStickToBottom } from 'use-stick-to-bottom'
import { Welcome } from './components/chat/welcome.tsx'
import { QuestionCard } from './components/chat/question-card.tsx'
import { ApprovalCard } from './components/chat/approval-card.tsx'
import {
  AttachmentPicker,
  prepareAttachments,
  DraftAttachments,
  type DraftAttachment,
} from './components/chat/attachments.tsx'
import {
  maxAttachments,
  maxTextAttachmentBytes,
  maxTotalAttachmentBytes,
  maxTotalTextAttachmentBytes,
  isTextAttachmentName,
  type AttachmentPayload,
  type AttachmentView,
  type WorkspaceFilePreview,
} from '@agent-workbench/protocol/attachments'
import { SessionSidebar, SessionMenu } from './components/chat/session-sidebar.tsx'
import { SessionLineageDialog } from './components/chat/session-lineage.tsx'
import { SessionSearch } from './components/chat/session-search.tsx'
import { ModelPicker } from './components/chat/model-picker.tsx'
import { ModelSwitch } from './components/chat/model-switch.tsx'
import { useSessionActivity } from './hooks/use-session-activity.ts'
import { reminderText, type SessionReminder } from './lib/session-reminders.ts'
import {
  continuationMetadataSchema,
  runActivitySchema,
  type RunActivity,
} from '@agent-workbench/protocol/run'
import { MemoryDialog } from './components/memory-dialog.tsx'
import { Message, liveEntries } from './components/chat/message.tsx'
import { Button } from './components/ui/button.tsx'
import { Dialog, DialogContent, DialogTitle, DialogDescription } from './components/ui/dialog.tsx'
import { activityLabels, deliveredNotice } from './lib/run-timeline.ts'
import { RunInspector } from './components/chat/run-inspector.tsx'
import type { SearchMode } from '@agent-workbench/protocol/search'
import type {
  ChatMode,
  HistoryPage,
  PublicProfile,
  ReasoningEffort,
} from '@agent-workbench/protocol/api'
import { ToolManager } from './components/tool-manager.tsx'
import { FileChanges } from './components/chat/file-changes.tsx'
import { GitReviewPanel } from './components/chat/git-review.tsx'
import { useComposerShortcuts } from './components/chat/composer-shortcuts.tsx'
import type { ShortcutCommand } from './lib/composer-shortcuts.ts'
import { WorkspaceBrowser } from './components/chat/workspace-browser.tsx'
import { ArtifactDialog } from './components/chat/artifact-dialog.tsx'
import type { Artifact, ArtifactMeta } from '@agent-workbench/protocol/artifacts'
import { savedWebArtifact, verifiedWebArtifact } from './lib/artifact-preview.ts'
import { SettingsDialog } from './components/settings-dialog.tsx'
import { ThemeManager } from './components/theme-manager.tsx'
import { ContextRing } from './components/context-usage.tsx'
import { UsagePanel } from './components/usage-panel.tsx'
import { Task, TaskTrigger, TaskContent, TaskItem } from './components/ai-elements/task.tsx'
import type { RunSummary, JobSummary } from '@agent-workbench/protocol/run'
import { api, path, paged, statusName, type Session, type Listing, type Usage } from './lib/api.ts'

import { latestWindow, refreshWindow, type HistoryWindow } from './lib/history-window.ts'

/** 只展示冻结的服务端原因；预算优先于长度标记。 */
/** 局部时钟只显示等待耗时，不推测执行百分比。 */
function ActivityStatus({ activity }: { activity?: RunActivity }) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (activity?.phase !== 'waiting') return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [activity?.at, activity?.phase])
  const label = activity ? activityLabels[activity.phase] : '正在准备请求'
  const elapsed =
    activity?.phase === 'waiting' ? Math.max(0, Math.floor((now - activity.at) / 1000)) : undefined
  return (
    <div
      role="status"
      aria-label="执行进度"
      className="flex items-center gap-2 text-xs text-muted-foreground"
    >
      <span className="size-2 animate-pulse rounded-full bg-primary" />
      {label}
      {elapsed !== undefined && <span> · {elapsed} 秒</span>}
    </div>
  )
}

function runNotice(state: Session['state']) {
  if (state.status === 'reconcile') return '结果待核实，不会自动重放；请人工核实后放弃。'
  if (state.status === 'running' && state.autoContinuation?.run === state.id) {
    const progress = continuationMetadataSchema.safeParse({ continuation: state.autoContinuation })
    if (progress.success)
      return `达到单次输出上限，自动续接中（${progress.data.continuation.count}/${progress.data.continuation.max}）`
  }
  if (state.status !== 'paused') return ''
  switch (state.budgetReason ?? state.reason) {
    case 'budget-tokens':
      return '累计 Token 预算已耗尽；请放弃或调整明确预算后恢复。'
    case 'budget-steps':
      return '累计模型调用/Steps 预算已耗尽；请放弃或调整明确预算后恢复。'
    case 'budget-time':
      return '累计运行时间已耗尽；请放弃或调整明确预算后恢复。'
    case 'budget-unknown':
      return '供应商用量未完整报告，无法安全续接；请放弃并开启新 Run。'
    case 'provider_headers_timeout':
      return '连接或等待响应头超时；请核实供应商状态，再恢复或放弃。'
    case 'provider_first_event_timeout':
      return '等待首个有效模型输出超时；请核实后恢复或放弃。'
    case 'provider_stream_idle_timeout':
      return '模型流长时间无有效进展；请核实已保存结果，再恢复或放弃。'
    case 'provider_stream_interrupted':
      return '模型响应流中断；请核实已保存结果，再恢复或放弃。'
    case 'provider_missing_finish':
      return '模型响应流缺少结束标记，未确认完成；请核实后恢复或放弃。'
    case 'provider_quota':
      return '供应商配额或账单限制；请检查配额后明确恢复或放弃。'
    case 'provider_rate_limit':
      return '供应商限流；请等待或检查限额后恢复或放弃。'
    case 'provider_auth':
      return '供应商身份认证或授权失败；请检查服务端模型配置。'
    case 'provider_context':
      return '供应商上下文空间不足；请核实模型窗口及已有上下文。'
    case 'provider_request':
      return '供应商拒绝请求参数；请检查服务端模型配置。'
    case 'provider_server':
      return '供应商服务异常；请核实后恢复或放弃。'
    case 'provider_connection':
      return '供应商连接异常；请检查连接后恢复或放弃。'
    case 'provider_error':
      return '供应商拒绝请求，原因待核实；请检查模型配置。'
    case 'tool_timeout':
      return '本地工具执行超时；请核实副作用记录，再恢复或放弃。'
    case 'cancelled':
      return '运行已停止，可核实后恢复或放弃。'
    case 'model_output':
      return '模型输出为空或异常，未确认完成；请核实后恢复或放弃。'
    case 'budget-context':
      return '上下文空间不足，已安全暂停。' + contextNextStep
    case 'continuation-review':
      return '执行计划仍有未完成事项；请查看任务计划，核实后放弃并开启新任务。'
    case 'delivery-missing':
      return '未核实本轮实际交付；请核实原因后恢复或放弃。'
    case 'delivery-blocked':
      return '当前工具或权限不足，实际交付受阻；请检查能力后恢复或放弃。'
    case 'completion-review':
      return '执行计划仍有未完成事项；请核实计划后恢复或放弃。'
    case 'verification':
      return '任务验收尚未全部通过，请查看运行详情并恢复或放弃。'
    case 'length':
      return '达到单次输出上限，当前无法自动续接；可手动继续生成或放弃。'
    default:
      return state.truncated
        ? '输出达到长度限制，可继续生成或放弃。'
        : '运行已暂停，可核实后恢复或放弃。'
  }
}

function seedApproval(session: Session): UIMessage | undefined {
  const approvals = session.resumeTools ?? session.state.approvals ?? []
  if (!approvals.length) return
  return {
    id: 'resume-' + session.id,
    role: 'assistant',
    parts: approvals.map((a) => ({
      ...(a.dynamic
        ? { type: 'dynamic-tool' as const, toolName: a.tool }
        : { type: ('tool-' + a.tool) as `tool-${string}` }),
      toolCallId: a.toolCallId,
      state: 'approval-responded',
      input: a.input,
      approval: { id: a.id, approved: a.decision === true },
    })),
  }
}
type QueuedMessage = {
  id: string
  session: string
  text: string
  files: DraftAttachment[]
  searchMode: SearchMode
  chatMode: ChatMode
  reasoning?: ReasoningEffort
  auto: boolean
  uncertain?: boolean
  referenceRejected?: boolean
}
const MAX_QUEUE = 6
function App() {
  const [listing, setListing] = useState<Listing | null>(null),
    [current, setCurrent] = useState<Session | null>(null),
    [busy, setBusy] = useState(false),
    [creating, setCreating] = useState(false),
    [live, setLive] = useState<UIMessage | null>(null),
    [userText, setUserText] = useState(''),
    [prompt, setPrompt] = useState(''),
    [searchMode, setSearchMode] = useState<SearchMode | undefined>(undefined),
    [chatMode, setChatMode] = useState<ChatMode>('agent'),
    [reasoning, setReasoning] = useState<ReasoningEffort>(),
    [notice, setNotice] = useState(''),
    [repairRun, setRepairRun] = useState<string | null>(null),
    [sidebar, setSidebar] = useState(false),
    [desktopCollapsed, setDesktopCollapsed] = useState(
      () => localStorage.getItem('aw-sidebar-collapsed') === '1'
    ),
    [panel, setPanelState] = useState<'run' | 'usage' | 'context' | 'plan' | 'files' | null>(null),
    [extension, setExtension] = useState<{
      kind: 'memory' | 'tools' | 'skills'
      seq: number
    }>(),
    [panelWidth, setPanelWidth] = useState(380),
    [artifactCatalog, setArtifactCatalog] = useState<{ session: string; items: ArtifactMeta[] }>(),
    [artifactRefresh, setArtifactRefresh] = useState(0),
    [artifactTarget, setArtifactTarget] = useState<{ session: string; id: string; seq: number }>(),
    [usage, setUsage] = useState<Usage | undefined>(undefined),
    [approvalBusy, setApprovalBusy] = useState(false),
    [approvalTarget, setApprovalTarget] = useState<{ session: string; run: string }>(),
    [controlBusy, setControlBusy] = useState(false),
    [chosenProfile, setChosenProfile] = useState(''),
    [chosenWorkspace, setChosenWorkspace] = useState(''),
    [chosenPreset, setChosenPreset] = useState<PresetId>('general'),
    [searchOpen, setSearchOpen] = useState(false),
    [searchArchived, setSearchArchived] = useState(false),
    [query, setQuery] = useState(''),
    [archived, setArchived] = useState(false),
    [attachments, setAttachments] = useState<DraftAttachment[]>([]),
    [attachmentBusy, setAttachmentBusy] = useState(false),
    [dropActive, setDropActive] = useState(false),
    [sentAttachments, setSentAttachments] = useState<AttachmentView[]>([]),
    [historyWindow, setHistoryWindow] = useState<HistoryWindow>(),
    [historyLoading, setHistoryLoading] = useState(false),
    [allAttachments, setAllAttachments] = useState<AttachmentView[]>([]),
    [attachmentError, setAttachmentError] = useState('')
  const [caret, setCaret] = useState(0)
  const [hasSelection, setHasSelection] = useState(false)
  const cancelComposerSelection = useRef<() => void>(() => {})
  const composerInteraction = useRef(0)
  const pendingCaret = useRef<
    | {
        session?: string
        text: string
        caret: number
        interaction: number
      }
    | undefined
  >(undefined)
  const [composing, setComposing] = useState(false)
  const [settingsRequest, setSettingsRequest] = useState<{ seq: number; tab?: 'context' }>()
  const [compactRequest, setCompactRequest] = useState<{ session: string; seq: number }>()
  const [filesTab, setFilesTab] = useState<'artifacts' | 'workspace'>('artifacts')
  const [queued, setQueued] = useState<QueuedMessage[]>([])
  const queueRef = useRef<QueuedMessage[]>([])
  const ownedSend = useRef(false)
  const stopIntent = useRef(false)
  const editingQueueRef = useRef<string | undefined>(undefined)
  const changeQueue = (change: (items: QueuedMessage[]) => QueuedMessage[]) => {
    queueRef.current = change(queueRef.current)
    setQueued(queueRef.current)
  }
  const pauseQueue = (id: string) =>
    changeQueue((items) =>
      items.map((item) => (item.session === id ? { ...item, auto: false } : item))
    )
  const [lineageSession, setLineageSession] = useState<string>()
  const [runTarget, setRunTarget] = useState<{
    session: string
    run: string
    job?: string
    seq: number
  }>()
  const sessionActivity = useSessionActivity(
    (target) => navigateReminder(target),
    (listing?.sessions ?? []).map((session) => session.id),
    () => {
      const session = currentRef.current
      return busyRef.current && streamRun.current
        ? streamRun.current
        : (session?.state.id ?? session?.runs?.[0]?.id)
    }
  )
  const artifactDirty = useRef(false)
  const artifactItems =
    artifactCatalog?.session === current?.id ? (artifactCatalog?.items ?? []) : []
  const hasArtifacts = artifactItems.length > 0
  function openWebArtifact(session: string, item: ArtifactMeta) {
    if (currentRef.current?.id !== session || !confirmArtifact()) return
    artifactDirty.current = false
    setFilesTab('artifacts')
    setPanelState('files')
    setArtifactTarget((previous) => ({ session, id: item.id, seq: (previous?.seq ?? 0) + 1 }))
    setArtifactRefresh((value) => value + 1)
  }
  const confirmArtifact = () => !artifactDirty.current || window.confirm('放弃未保存的产物修改？')
  const [mobileDetails, setMobileDetails] = useState(() => matchMedia('(max-width:1023px)').matches)
  useEffect(() => {
    const m = matchMedia('(max-width:1023px)')
    const change = () => setMobileDetails(m.matches)
    m.addEventListener('change', change)
    return () => m.removeEventListener('change', change)
  }, [])
  function setPanel(next: typeof panel | ((v: typeof panel) => typeof panel)) {
    const target = typeof next === 'function' ? next(panel) : next
    if (target === panel) return
    if (panel === 'files' && !confirmArtifact()) return
    artifactDirty.current = false
    if (target !== 'files') setArtifactTarget(undefined)
    setPanelState(target)
    if (!target)
      requestAnimationFrame(() =>
        document.querySelector<HTMLButtonElement>('[aria-label="运行详情"]')?.focus()
      )
  }
  const createLock = useRef(false)
  const attachmentLock = useRef(false)
  const controlLock = useRef(false)
  useEffect(() => {
    const desktop = matchMedia('(min-width:768px)')
    const change = () => {
      if (desktop.matches) setSidebar(false)
    }
    desktop.addEventListener('change', change)
    return () => desktop.removeEventListener('change', change)
  }, [])
  useEffect(() => {
    localStorage.setItem('aw-sidebar-collapsed', desktopCollapsed ? '1' : '0')
  }, [desktopCollapsed])
  useEffect(() => {
    function handle(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setSearchArchived(false)
        setSearchOpen(true)
      }
    }
    window.addEventListener('keydown', handle)
    return () => window.removeEventListener('keydown', handle)
  }, [])
  const filters = useRef({ query: '', archived: false }),
    listGeneration = useRef(0),
    selectionGeneration = useRef(0),
    snapshotSequence = useRef(0),
    appliedSnapshot = useRef(0)
  const drafts = useRef(new Map<string, { text: string; files: DraftAttachment[] }>()),
    draftRef = useRef({ text: '', files: [] as DraftAttachment[] })
  useEffect(() => {
    draftRef.current = { text: prompt, files: attachments }
  }, [prompt, attachments])
  const profileChoice = useRef<string>(''),
    workspaceChoice = useRef<string>(''),
    presetChoice = useRef<PresetId | undefined>(undefined),
    busyRef = useRef(false),
    streamRun = useRef<string | null>(null),
    streamedApproval = useRef(false),
    currentRef = useRef<Session | null>(null),
    promptRef = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const request = pendingCaret.current
    if (!request) return
    pendingCaret.current = undefined
    const input = promptRef.current
    // controlled value 提交会将原生光标移至末尾；同次布局提交后恢复，避免迟到帧与 select 事件竞争。
    if (
      !composing &&
      composerInteraction.current === request.interaction &&
      currentRef.current?.id === request.session &&
      draftRef.current.text === request.text &&
      input?.value === request.text
    ) {
      input.focus()
      input.setSelectionRange(request.caret, request.caret)
    }
  }, [prompt, caret, current?.id, composing])
  useLayoutEffect(() => {
    const input = promptRef.current
    if (!input) return
    input.style.height = 'auto'
    input.style.height = Math.min(input.scrollHeight, 184) + 'px'
  }, [prompt])
  const { scrollRef, contentRef, isAtBottom, scrollToBottom, stopScroll } = useStickToBottom({
    initial: 'instant',
    resize: 'instant',
  })
  const historyAnchor = useRef<{ index: number; y: number } | undefined>(undefined)
  const historyPosition = useRef<{ top?: number; match?: number } | undefined>(undefined)
  const historyCache = useRef(
    new Map<string, { window: HistoryWindow; top: number; bottom: boolean }>()
  )
  const atBottomRef = useRef(isAtBottom)
  atBottomRef.current = isAtBottom
  const historyWindowRef = useRef<HistoryWindow | undefined>(undefined)
  historyWindowRef.current = historyWindow
  const visibleWindow =
    historyWindow?.id === current?.id ? historyWindow : current ? latestWindow(current) : undefined
  const historyStart = visibleWindow?.start ?? 0
  const visibleEntries = visibleWindow?.entries ?? []
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    if (historyPosition.current) {
      const position = historyPosition.current
      historyPosition.current = undefined
      stopScroll()
      if (position.match !== undefined) {
        const target = document.getElementById('history-' + position.match)
        if (target) target.scrollIntoView({ block: 'center' })
      } else if (position.top !== undefined) el.scrollTop = position.top
      return
    }
    const anchor = historyAnchor.current
    if (anchor) {
      historyAnchor.current = undefined
      const item = document.getElementById('history-' + anchor.index)
      if (item) {
        stopScroll()
        el.scrollTop += item.getBoundingClientRect().y - anchor.y
      }
    }
  }, [historyWindow, scrollRef, stopScroll])
  const update = useCallback((value: Session, sequence = ++snapshotSequence.current) => {
    // 本地权威状态更新与已接收的快照共用单调序号，迟到的旧请求不能回退会话。
    appliedSnapshot.current = sequence
    currentRef.current = value
    setCurrent(value)
    setHistoryWindow((old) => {
      const latest = latestWindow(value)
      return old?.id === value.id && !old.next && old.entries.length <= 50 && atBottomRef.current
        ? latest
        : refreshWindow(old, latest)
    })
    setUsage(value.usage)
    localStorage.setItem('aw-session', value.id)
  }, [])
  async function readHistory(direction: 'previous' | 'next') {
    const old = historyWindowRef.current
    const cursor = old?.[direction]
    if (!old || !cursor || historyLoading || busyRef.current) return
    const generation = selectionGeneration.current
    setHistoryLoading(true)
    try {
      const page = await api<HistoryPage>(
        path(old.id) +
          '/history?' +
          (direction === 'previous' ? 'before=' : 'after=') +
          encodeURIComponent(cursor)
      )
      if (
        generation !== selectionGeneration.current ||
        currentRef.current?.id !== old.id ||
        historyWindowRef.current !== old
      )
        return
      if (direction === 'previous' ? page.end !== old.start : page.start !== old.end)
        throw Error('历史位置已变化，请重新打开会话')
      if (direction === 'previous') {
        const item = document.getElementById('history-' + old.start)
        if (item) historyAnchor.current = { index: old.start, y: item.getBoundingClientRect().y }
        setHistoryWindow({
          ...old,
          start: page.start,
          previous: page.previous,
          entries: [...page.entries, ...old.entries],
          total: page.total,
        })
      } else {
        setHistoryWindow({
          ...old,
          end: page.end,
          next: page.next,
          total: page.total,
          entries: [...old.entries, ...page.entries],
        })
      }
    } catch (error) {
      if (generation === selectionGeneration.current && currentRef.current?.id === old.id) {
        try {
          const latest = await api<Session>(paged(path(old.id)))
          if (generation === selectionGeneration.current && currentRef.current?.id === old.id) {
            update(latest)
            setHistoryWindow(latestWindow(latest))
            setNotice('历史位置已变化，已重新读取最新消息')
            requestAnimationFrame(() => void scrollToBottom({ animation: 'instant' }))
          }
        } catch {
          fail(error)
        }
      }
    } finally {
      setHistoryLoading(false)
    }
  }
  function showLatest() {
    const value = currentRef.current
    if (value && historyWindowRef.current?.next) setHistoryWindow(latestWindow(value))
    void scrollToBottom()
    requestAnimationFrame(() => void scrollToBottom())
  }
  const list = useCallback(async () => {
    const generation = ++listGeneration.current
    const params = new URLSearchParams()
    if (filters.current.query) params.set('q', filters.current.query)
    if (filters.current.archived) params.set('archived', '1')
    const result = await api<Listing>(
      '/api/sessions' + (params.size ? '?' + params.toString() : '')
    )
    if (generation === listGeneration.current) setListing(result)
    if (
      !profileChoice.current ||
      !result.profiles?.some((p) => p.id === profileChoice.current && p.available)
    ) {
      profileChoice.current = result.defaultProfile ?? ''
      setChosenProfile(profileChoice.current)
    }
    if (
      !workspaceChoice.current ||
      !result.workspaces?.some((w) => w.id === workspaceChoice.current)
    ) {
      workspaceChoice.current = result.defaultWorkspace ?? ''
      setChosenWorkspace(workspaceChoice.current)
    }
    if (!presetChoice.current || !result.presets?.some((p) => p.id === presetChoice.current)) {
      presetChoice.current = result.defaultPreset ?? 'general'
      setChosenPreset(presetChoice.current)
    }
    return result
  }, [])
  const fail = (error: unknown) =>
    setNotice(error instanceof Error ? error.message : '操作失败，请检查本地服务')
  const select = useCallback(
    async (id: string, searchLocator?: string, approvalRun?: string) => {
      if (busyRef.current || !confirmArtifact()) return
      pendingCaret.current = undefined
      cancelComposerSelection.current()
      artifactDirty.current = false
      setApprovalTarget(undefined)
      setRunTarget(undefined)
      const generation = ++selectionGeneration.current
      const old = currentRef.current?.id
      if (old && old !== id) {
        const window = historyWindowRef.current,
          el = scrollRef.current
        if (window && el) {
          historyCache.current.delete(old)
          historyCache.current.set(old, {
            window,
            top: el.scrollTop,
            bottom: !window.next && el.scrollHeight - el.clientHeight - el.scrollTop < 32,
          })
          if (historyCache.current.size > 8)
            historyCache.current.delete(historyCache.current.keys().next().value!)
        }
        drafts.current.delete(old)
        drafts.current.set(old, draftRef.current)
        if (drafts.current.size > 32) drafts.current.delete(drafts.current.keys().next().value!)
      }
      const session = await api<Session>(paged(path(id)))
      const match = searchLocator
        ? await api<HistoryPage>(path(id) + '/history?locate=' + encodeURIComponent(searchLocator))
        : undefined
      if (generation !== selectionGeneration.current || busyRef.current) return
      if (old !== id) setNotice('')
      const sameModel = session.model?.id === currentRef.current?.model?.id
      setReasoning((value) =>
        sameModel && value && session.model?.reasoning?.levels.includes(value) ? value : undefined
      )
      historyAnchor.current = undefined
      historyPosition.current = undefined
      const cached = historyCache.current.get(id)
      const latest = latestWindow(session)
      if (approvalRun) {
        update(session)
        setHistoryWindow(latest)
        if (
          !session.readOnly &&
          !session.archived &&
          session.state.id === approvalRun &&
          session.state.status === 'awaiting' &&
          session.state.approvals?.some((a) => a.decision === undefined)
        )
          setApprovalTarget({ session: id, run: approvalRun })
        else setNotice('审批状态已变化或会话为只读，请查看当前会话。')
      } else if (match?.matchIndex !== undefined) {
        historyPosition.current = { match: match.matchIndex }
        update(session)
        setHistoryWindow({ ...match, id })
      } else if (old !== id && cached && !cached.bottom) {
        historyPosition.current = { top: cached.top }
        update(session)
        setHistoryWindow(refreshWindow(cached.window, latest))
      } else {
        update(session)
        setHistoryWindow(latest)
        requestAnimationFrame(() => void scrollToBottom({ animation: 'instant' }))
      }
      setLive(null)
      setUserText('')
      setSentAttachments([])
      setSidebar(false)
      if (old !== id) {
        const saved = drafts.current.get(id)
        draftRef.current = { text: saved?.text ?? '', files: saved?.files ?? [] }
        setPrompt(draftRef.current.text)
        setAttachments(draftRef.current.files)
      }
      await list()
      return true
    },
    [list, update, scrollRef, scrollToBottom]
  )
  async function navigateReminder(target: SessionReminder): Promise<boolean> {
    if (busyRef.current || approvalBusy || controlBusy || attachmentBusy || creating) {
      setNotice('当前操作进行中，请稍后查看会话提醒。')
      return false
    }
    try {
      if (
        !(await select(
          target.session,
          undefined,
          target.kind === 'approval' ? target.run : undefined
        ))
      )
        return false
      const session = currentRef.current
      if (!session || session.id !== target.session) return false
      if (target.kind === 'approval') {
        return (
          !session.archived &&
          !session.readOnly &&
          session.state.id === target.run &&
          session.state.status === 'awaiting' &&
          !!session.state.approvals?.some((a) => a.decision === undefined)
        )
      }
      if (
        !session.runs?.some((r) => r.id === target.run) ||
        (target.job && !session.jobs?.some((j) => j.id === target.job && j.run === target.run))
      ) {
        setNotice('该运行记录已超出当前可见范围或状态变化，请查看会话记录。')
        return false
      }
      setRunTarget({ session: target.session, run: target.run, job: target.job, seq: Date.now() })
      setPanel('run')
      return true
    } catch (error) {
      fail(error)
      return false
    }
  }
  const resetFilter = () => {
    filters.current = { query: '', archived: false }
    setQuery('')
    setArchived(false)
  }
  const newChat = useCallback(async () => {
    if (busyRef.current || createLock.current || !confirmArtifact()) return
    pendingCaret.current = undefined
    cancelComposerSelection.current()
    createLock.current = true
    setCreating(true)
    try {
      resetFilter()
      const result = await api<Session>(paged('/api/sessions'), {
        profile: profileChoice.current || undefined,
        workspace: workspaceChoice.current || undefined,
        preset: presetChoice.current,
      })
      await select(result.id)
      return result
    } finally {
      createLock.current = false
      setCreating(false)
    }
  }, [select])
  const reload = useCallback(
    async (id = currentRef.current?.id, settleStream = false) => {
      if (!id) return
      const generation = selectionGeneration.current,
        sequence = ++snapshotSequence.current
      const value = await api<Session>(paged(path(id)))
      const sameSession =
        generation === selectionGeneration.current && currentRef.current?.id === id
      const accepted = sameSession && sequence > appliedSnapshot.current
      if (sameSession) {
        // 权威历史与临时流式消息在同一个 React 更新批次交接，不能等待异步列表刷新后才清除。
        if (settleStream) {
          setLive(null)
          setUserText('')
          setSentAttachments([])
        }
        if (accepted) update(value, sequence)
      }
      await list()
      // 被丢弃的快照也不能作为后续自动发送的权威依据。
      return accepted ? value : undefined
    },
    [list, update]
  )
  useEffect(() => {
    filters.current = { query, archived }
    const timer = setTimeout(() => void list().catch(fail), 180)
    return () => clearTimeout(timer)
  }, [query, archived, list])
  useEffect(() => {
    let closed = false
    void (async () => {
      try {
        const result = await list()
        if (closed) return
        const last = localStorage.getItem('aw-session')
        if (last) {
          try {
            await select(last)
            setNotice('')
            return
          } catch {
            localStorage.removeItem('aw-session')
          }
        }
        if (result.sessions.length) await select(result.sessions[0].id)
        else if (result.defaultProfile) await newChat()
        else {
          setNotice('请先在左下角设置中配置模型')
          return
        }
        setNotice('')
      } catch {
        if (!closed) setNotice('连接失败，请检查本地服务配置')
      }
    })()
    return () => {
      closed = true
    }
  }, [list, select, newChat])
  useEffect(() => {
    if (!current) return
    const id = current.id
    let closed = false,
      request = 0,
      latestRuns = 0,
      latestUsage = 0,
      latestJobs = 0
    const timer = setInterval(() => {
      const sequence = ++request,
        generation = selectionGeneration.current,
        snapshot = appliedSnapshot.current
      const sameSnapshot = () =>
        !closed &&
        currentRef.current?.id === id &&
        selectionGeneration.current === generation &&
        appliedSnapshot.current === snapshot
      if (busyRef.current) {
        void api<RunSummary[]>(path(id) + '/runs')
          .then((runs) => {
            if (sameSnapshot() && currentRef.current && busyRef.current && sequence > latestRuns) {
              latestRuns = sequence
              const next = { ...currentRef.current, runs, plan: runs[0]?.plan ?? [] }
              currentRef.current = next
              setCurrent(next)
            }
          })
          .catch(() => {})
        if (panel === 'usage' || panel === 'context')
          void api<Usage>(path(id) + '/usage')
            .then((v) => {
              if (sameSnapshot() && sequence > latestUsage) {
                latestUsage = sequence
                setUsage(v)
              }
            })
            .catch(() => {})
      } else if (currentRef.current?.state.status === 'running') void reload(id).catch(() => {})
      if (currentRef.current?.jobs?.some((j) => j.status === 'running'))
        void api<JobSummary[]>(path(id) + '/jobs')
          .then((jobs) => {
            if (sameSnapshot() && currentRef.current && sequence > latestJobs) {
              latestJobs = sequence
              const next = { ...currentRef.current, jobs }
              currentRef.current = next
              setCurrent(next)
            }
          })
          .catch(() => {})
    }, 1800)
    return () => {
      closed = true
      clearInterval(timer)
    }
  }, [current?.id, reload, panel])
  async function drive(
    mode: 'send' | 'resume',
    text = '',
    sessionOverride?: Session,
    files: DraftAttachment[] = [],
    queuedItem?: QueuedMessage,
    expectedCompletedRun?: string
  ) {
    if (busyRef.current) return
    if (historyWindowRef.current?.next && currentRef.current)
      setHistoryWindow(latestWindow(currentRef.current))
    let session = sessionOverride ?? currentRef.current
    if (!session) {
      session = (await newChat()) ?? currentRef.current
    }
    if (!session || session.id !== currentRef.current?.id) return
    const id = session.id
    // 发送开始后不能接收此前的会话选择或旧轮询；最终仍从服务端读取真实状态。
    ++selectionGeneration.current
    appliedSnapshot.current = ++snapshotSequence.current
    busyRef.current = true
    ownedSend.current = mode === 'send'
    stopIntent.current = false
    setBusy(true)
    streamRun.current = null
    streamedApproval.current = false
    setRepairRun(null)
    setLive(null)
    setUserText(mode === 'send' ? text || '请分析用户提供的附件。' : '')
    setSentAttachments(files.map((f) => f.preview))
    setNotice(files.length ? '正在发送并解析附件…' : '正在运行…')
    let transferFailed = false,
      streamFailed = false,
      acceptedRun: string | null = null,
      rejectedResponse = false
    const transport = new DefaultChatTransport({
      api: path(id) + '/chat',
      fetch: async (input, init) => {
        const response = await fetch(input, init)
        if (response.ok) {
          acceptedRun = response.headers.get('x-workbench-run-id')
          streamRun.current = acceptedRun
        } else rejectedResponse = [409, 413, 429].includes(response.status)
        return response
      },
      prepareSendMessagesRequest: () => ({
        body:
          mode === 'send'
            ? {
                action: mode,
                text,
                attachments: files.flatMap((f) => (f.payload ? [f.payload] : [])),
                workspaceReferences: files.flatMap((f) => (f.reference ? [f.reference] : [])),
                mcpReferences: files.flatMap((f) => (f.mcpReference ? [f.mcpReference] : [])),
                skillReferences: files.flatMap((f) => (f.skillReference ? [f.skillReference] : [])),
                artifactReferences: files.flatMap((f) =>
                  f.artifactReference ? [f.artifactReference] : []
                ),
                searchMode: queuedItem?.searchMode ?? searchMode ?? listing?.search?.mode ?? 'auto',
                chatMode: queuedItem?.chatMode ?? chatMode,
                expectedCompletedRun,
                reasoning:
                  (queuedItem ? queuedItem.reasoning : reasoning) &&
                  session?.model?.reasoning?.levels.includes(
                    (queuedItem ? queuedItem.reasoning : reasoning)!
                  )
                    ? queuedItem
                      ? queuedItem.reasoning
                      : reasoning
                    : undefined,
              }
            : { action: mode },
      }),
    })
    try {
      const stream = await transport.sendMessages({
        chatId: id,
        messages:
          mode === 'send'
            ? [{ id: crypto.randomUUID(), role: 'user', parts: [{ type: 'text', text }] }]
            : [],
        trigger: 'submit-message',
        messageId: undefined,
        abortSignal: undefined,
      })
      let receivedFinish = false
      const observedStream = stream.pipeThrough(
        new TransformStream<UIMessageChunk, UIMessageChunk>({
          transform(chunk, controller) {
            if (chunk.type === 'finish') receivedFinish = true
            controller.enqueue(chunk)
          },
        })
      )
      for await (const message of readUIMessageStream({
        stream: observedStream,
        message: mode === 'resume' ? seedApproval(session) : undefined,
        onError: () => {
          streamFailed = true
          setNotice('运行中断，正在同步权威会话状态')
        },
      })) {
        streamedApproval.current = message.parts.some(
          (part) => 'state' in part && part.state === 'approval-requested'
        )
        setLive(structuredClone(message))
        const raw = message.metadata as { continuation?: unknown; activity?: unknown } | undefined
        const observed = runActivitySchema.safeParse(raw?.activity)
        if (
          observed.success &&
          observed.data.run === acceptedRun &&
          observed.data.phase === 'repair'
        )
          setRepairRun(acceptedRun)
        const progress = continuationMetadataSchema.safeParse({ continuation: raw?.continuation })
        if (
          progress.success &&
          progress.data.continuation.run === acceptedRun &&
          !stopIntent.current
        ) {
          setNotice(
            `达到单次输出上限，自动续接中（${progress.data.continuation.count}/${progress.data.continuation.max}）`
          )
        }
      }
      // SSE 被中间层无错误截断也可能正常 EOF；没有真实 finish 就不能自动领取下一条。
      if (!receivedFinish) {
        streamFailed = true
        setNotice('运行流未确认结束，正在同步权威会话状态；待发送消息不会自动发出')
      } else if (!streamFailed) setNotice('运行状态已同步')
    } catch {
      transferFailed = true
      setNotice(
        rejectedResponse &&
          files.some(
            (f) => f.reference || f.artifactReference || f.skillReference || f.mcpReference
          )
          ? '文件引用或会话状态已变化，已暂停发送；请重新选择引用后再发送'
          : '传输中断或会话状态已变更，正在同步；请核实后再发送'
      )
    } finally {
      let authoritative: Session | undefined
      try {
        authoritative = await reload(id, true)
        if (authoritative && runNotice(authoritative.state))
          setNotice(runNotice(authoritative.state))
      } catch {
        setNotice('无法读取会话，刷新后核实；不会自动重发')
      }
      // 传输不确定且没有服务器 Run ID：保留为人工核实条目，绝不自动或直接恢复到发送框。
      if (transferFailed && mode === 'send' && !acceptedRun) {
        const item = queuedItem ?? {
          id: crypto.randomUUID(),
          session: id,
          text,
          files,
          searchMode: searchMode ?? listing?.search?.mode ?? 'auto',
          chatMode,
          reasoning,
          auto: false,
        }
        changeQueue((items) => [
          {
            ...item,
            auto: false,
            uncertain: !rejectedResponse,
            referenceRejected:
              rejectedResponse &&
              files.some(
                (f) => !!(f.reference || f.artifactReference || f.skillReference || f.mcpReference)
              ),
          },
          ...items,
        ])
      }
      // 仅本页拥有的正常 send 且明确收到该 Run 的服务器完成状态，才自动领取下一条。
      const completed = authoritative?.runs?.[0]
      const eligible =
        ownedSend.current &&
        !stopIntent.current &&
        !transferFailed &&
        !streamFailed &&
        acceptedRun &&
        completed?.id === acceptedRun &&
        completed.status === 'completed' &&
        authoritative?.state.status === 'idle' &&
        !authoritative.archived &&
        !authoritative.readOnly &&
        !authoritative.jobs?.some((job) => ['running', 'interrupted'].includes(job.status))
      if (!eligible) pauseQueue(id)
      const next = eligible ? queueRef.current.find((item) => item.session === id) : undefined
      if (next && editingQueueRef.current) pauseQueue(id)
      busyRef.current = false
      ownedSend.current = false
      setBusy(false)
      if (
        next?.auto &&
        !editingQueueRef.current &&
        currentRef.current?.id === id &&
        authoritative &&
        completed
      ) {
        changeQueue((items) => items.filter((item) => item.id !== next.id))
        // 先同步领取，再发请求；服务端事务 CAS 防止另一页抢先完成新 Run。
        void drive('send', next.text, authoritative, next.files, next, completed.id).catch(fail)
      }
    }
  }
  async function approve(id: string, allow: boolean, answer?: string) {
    const session = currentRef.current
    if (!session || approvalBusy || busyRef.current) return
    const generation = selectionGeneration.current
    setApprovalBusy(true)
    try {
      const next = await api<Session>(paged(path(session.id) + '/approval'), { id, allow, answer })
      // 审批可能已经持久化，但用户切换会话后不能把原 Run 继续到当前会话。
      if (generation !== selectionGeneration.current || currentRef.current?.id !== session.id) {
        await list()
        return
      }
      update(next)
      if (!next.state.approvals?.some((a) => a.decision === undefined))
        await drive('resume', '', next)
    } catch (error) {
      fail(error)
    } finally {
      setApprovalBusy(false)
    }
  }
  async function control(action: 'stop' | 'abandon') {
    const s = currentRef.current
    if (!s || controlLock.current) return
    if (action === 'stop') {
      stopIntent.current = true
      pauseQueue(s.id)
    }
    const generation = selectionGeneration.current
    controlLock.current = true
    setControlBusy(true)
    try {
      if (action === 'abandon' && !confirm('放弃未完成请求？已完成的外部工具操作不会撤销。')) return
      const next = await api<Session>(paged(path(s.id) + '/' + action), {})
      if (generation !== selectionGeneration.current || currentRef.current?.id !== s.id) return
      if (!busyRef.current) update(next)
      if (action === 'stop') setNotice('已请求停止，正在同步运行状态')
      else {
        setNotice('已放弃本次运行；已发生的操作不会撤销')
        await list()
      }
    } catch (error) {
      fail(error)
    } finally {
      controlLock.current = false
      setControlBusy(false)
    }
  }
  async function cancelJob(id: string) {
    const session = currentRef.current
    if (!session || !confirm('停止该后台命令？已发生的副作用不会撤销。')) return
    try {
      await api<Session>(paged(path(session.id) + '/jobs/' + id + '/cancel'), {})
      await reload(session.id)
    } catch (error) {
      fail(error)
    }
  }
  async function forkSession(
    id: string,
    before?: number,
    mode: 'edit' | 'retry' | 'continue' = 'edit'
  ) {
    if (busyRef.current || !confirmArtifact()) return
    try {
      const result = await api<{
        session: Session
        draft?: string
        draftAttachments?: AttachmentPayload[]
        draftPreviews?: AttachmentView[]
      }>(paged(path(id) + '/fork'), before === undefined ? {} : { before })
      artifactDirty.current = false
      resetFilter()
      await select(result.session.id)
      if (currentRef.current?.id !== result.session.id) return
      setPrompt(mode === 'continue' ? '' : (result.draft ?? ''))
      const files = (mode === 'continue' ? [] : (result.draftAttachments ?? [])).map(
        (payload, index) => ({
          payload,
          preview: result.draftPreviews?.[index] ?? {
            name: payload.name,
            mediaType: 'text/plain',
            size: Math.floor((payload.data.length * 3) / 4),
          },
        })
      )
      setAttachments(files)
      if (mode !== 'continue' && result.draft) promptRef.current?.focus()
      setNotice(
        files.some(
          (file) =>
            file.preview.workspaceReference ||
            file.preview.artifactReference ||
            file.preview.skillReference ||
            file.preview.mcpReference
        )
          ? '已创建独立分支；历史引用转为已保存文本附件，不重新读取工作区或产物'
          : '已创建独立分支；历史工具不会被自动重放'
      )
      if (mode === 'retry' && (result.draft || files.length)) {
        setPrompt('')
        setAttachments([])
        await drive('send', result.draft ?? '', result.session, files)
      }
    } catch (error) {
      fail(error)
    }
  }
  async function switchSessionModel(id: string, profile: PublicProfile) {
    if (
      currentRef.current?.id !== id ||
      busyRef.current ||
      createLock.current ||
      attachmentLock.current
    )
      throw Error('当前会话或状态已变化，请重新选择')
    if (!profile.switchKey || !confirmArtifact()) throw Error('已取消模型切换')
    createLock.current = true
    setCreating(true)
    try {
      const result = await api<Session>(paged(path(id) + '/switch-model'), {
        profile: profile.id,
        confirmation: profile.switchKey,
      })
      artifactDirty.current = false
      resetFilter()
      await select(result.id)
      setNotice('已创建独立模型分支；未发送消息或重放历史工具')
    } finally {
      createLock.current = false
      setCreating(false)
    }
  }
  async function importSession(file: File) {
    if (file.size > 110 * 1024) throw Error('导入文件超过 110 KiB')
    let transcript: unknown
    try {
      transcript = JSON.parse(await file.text())
    } catch {
      throw Error('请选择有效的会话 JSON 备份')
    }
    const imported = await api<Session>(paged('/api/sessions/import'), {
      profile: profileChoice.current || undefined,
      workspace: workspaceChoice.current || undefined,
      preset: presetChoice.current,
      transcript,
    })
    resetFilter()
    await select(imported.id)
    setNotice('已导入纯文本会话，不恢复历史工具或审批')
  }
  async function sessionAction(
    session: Listing['sessions'][number],
    action: 'rename' | 'pin' | 'archive' | 'fork' | 'delete' | 'export' | 'export-md' | 'lineage',
    title?: string
  ) {
    try {
      if (action === 'lineage') {
        setLineageSession(session.id)
        return
      }
      if (action === 'fork') {
        await forkSession(session.id)
        return
      }
      if (action === 'export' || action === 'export-md') {
        const response = await fetch(
          path(session.id) + '/export' + (action === 'export-md' ? '?format=markdown' : ''),
          { cache: 'no-store' }
        )
        if (!response.ok) throw Error('导出失败')
        const url = URL.createObjectURL(await response.blob()),
          link = document.createElement('a')
        link.href = url
        link.download =
          '会话-' + session.id.slice(0, 8) + (action === 'export-md' ? '.md' : '.json')
        link.click()
        setTimeout(() => URL.revokeObjectURL(url), 1000)
        return
      }
      if (action === 'delete') {
        await api(path(session.id) + '/delete', {})
        drafts.current.delete(session.id)
        changeQueue((items) => items.filter((item) => item.session !== session.id))
        const result = await list()
        if (currentRef.current?.id === session.id) {
          resetFilter()
          const fallback = result.sessions.find((s) => !s.archived)
          if (fallback) await select(fallback.id)
          else await newChat()
        }
        return
      }
      const patch =
        action === 'rename'
          ? { title }
          : action === 'pin'
            ? { pinned: !session.pinned }
            : { archived: !session.archived }
      const result = await api<Session>(paged(path(session.id) + '/metadata'), patch)
      if (currentRef.current?.id === session.id) update(result)
      await list()
    } catch (error) {
      fail(error)
    }
  }
  const disabled =
    busy ||
    creating ||
    !current ||
    current.archived ||
    current.readOnly ||
    current.state.status !== 'idle'
  const mustAbandon =
    current?.state.status === 'paused' &&
    ['budget-unknown', 'continuation-review'].includes(
      current.state.budgetReason ?? current.state.reason ?? ''
    )
  const queueable =
    !!current &&
    !current.archived &&
    !current.readOnly &&
    !creating &&
    !mustAbandon &&
    !['awaiting', 'reconcile'].includes(current.state.status) &&
    !live?.parts.some((part) => 'state' in part && part.state === 'approval-requested') &&
    (busy || ['running', 'paused'].includes(current.state.status))
  const inputDisabled = disabled && !queueable
  const sessionQueue = queued.filter((item) => item.session === current?.id)
  const workspaceAvailable =
    !!current?.workspaceInfo &&
    current.workspaceInfo.mode !== 'off' &&
    !current.readOnly &&
    !current.archived
  function addWorkspaceReference(file: WorkspaceFilePreview) {
    if (inputDisabled || attachmentBusy || !workspaceAvailable) return false
    const files = draftRef.current.files
    if (files.some((item) => item.reference?.path === file.path)) {
      setNotice('文件已引用，请先移除旧引用再选择新版本')
      return false
    }
    if (
      files.length >= maxAttachments ||
      !file.size ||
      file.size > maxTextAttachmentBytes ||
      files.reduce((n, item) => n + item.preview.size, 0) + file.size > maxTotalAttachmentBytes ||
      files
        .filter(
          (item) =>
            item.reference ||
            item.artifactReference ||
            item.skillReference ||
            item.mcpReference ||
            (!!item.payload && isTextAttachmentName(item.payload.name))
        )
        .reduce((n, item) => n + item.preview.size, 0) +
        file.size >
        maxTotalTextAttachmentBytes
    ) {
      setNotice('附件及文件引用合计最多 3 项，单个引用不超过 32 KiB，文本总量 40 KiB')
      return false
    }
    const reference = { path: file.path, sha256: file.sha256 }
    const next: DraftAttachment[] = [
      ...files,
      {
        reference,
        preview: {
          name: file.path.split('/').at(-1)!,
          mediaType: 'text/plain',
          size: file.size,
          workspaceReference: reference,
        },
      },
    ]
    draftRef.current = { ...draftRef.current, files: next }
    setAttachments(next)
    if (mobileDetails) setPanel(null)
    requestAnimationFrame(() => promptRef.current?.focus())
    return true
  }
  function addArtifactReference(session: string, file: Artifact) {
    const active = currentRef.current
    if (
      active?.id !== session ||
      active.readOnly ||
      active.archived ||
      inputDisabled ||
      attachmentBusy ||
      file.mediaType ||
      !file.size
    )
      return false
    const files = draftRef.current.files
    if (
      files.some(
        (item) =>
          item.artifactReference?.id === file.id && item.artifactReference.version === file.version
      )
    ) {
      setNotice('该产物版本已经引用')
      return false
    }
    if (
      files.length >= maxAttachments ||
      file.size > maxTextAttachmentBytes ||
      files.reduce((n, item) => n + item.preview.size, 0) + file.size > maxTotalAttachmentBytes ||
      files
        .filter(
          (item) =>
            item.reference ||
            item.artifactReference ||
            item.skillReference ||
            item.mcpReference ||
            (!!item.payload && isTextAttachmentName(item.payload.name))
        )
        .reduce((n, item) => n + item.preview.size, 0) +
        file.size >
        maxTotalTextAttachmentBytes
    ) {
      setNotice('附件及引用合计最多 3 项，单个引用不超过 32 KiB，文本总量 40 KiB')
      return false
    }
    const artifactReference = { id: file.id, version: file.version }
    const next: DraftAttachment[] = [
      ...files,
      {
        artifactReference,
        preview: { name: file.name, size: file.size, mediaType: 'text/plain', artifactReference },
      },
    ]
    draftRef.current = { ...draftRef.current, files: next }
    setAttachments(next)
    if (mobileDetails) setPanel(null)
    requestAnimationFrame(() => {
      if (currentRef.current?.id === session) promptRef.current?.focus()
    })
    return true
  }
  function addSkillReference(session: string | undefined, skill: SkillInfo) {
    if (
      currentRef.current?.id !== session ||
      inputDisabled ||
      attachmentBusy ||
      !skill.valid ||
      !skill.digest ||
      !skill.size
    )
      return false
    const files = draftRef.current.files
    if (files.some((f) => f.skillReference?.name === skill.name)) {
      setNotice('技能已引用')
      return false
    }
    if (
      files.length >= maxAttachments ||
      skill.size > maxTextAttachmentBytes ||
      files.reduce((n, f) => n + f.preview.size, 0) + skill.size > maxTotalAttachmentBytes ||
      files
        .filter((f) => !f.payload || isTextAttachmentName(f.payload.name))
        .reduce((n, f) => n + f.preview.size, 0) +
        skill.size >
        maxTotalTextAttachmentBytes
    ) {
      setNotice('技能、附件及文件引用合计最多 3 项，文本总量 40 KiB')
      return false
    }
    const skillReference = { name: skill.name, digest: skill.digest }
    const next: DraftAttachment[] = [
      ...files,
      {
        skillReference,
        preview: { name: skill.name, size: skill.size, mediaType: 'text/plain', skillReference },
      },
    ]
    draftRef.current = { ...draftRef.current, files: next }
    setAttachments(next)
    requestAnimationFrame(() => promptRef.current?.focus())
    return true
  }
  function addMcpReference(
    session: string | undefined,
    reference: McpReference,
    item: McpReferenceItem
  ) {
    if (
      !session ||
      currentRef.current?.id !== session ||
      inputDisabled ||
      attachmentBusy ||
      !item.manualAllowed
    )
      return false
    const files = draftRef.current.files
    if (
      files.some(
        (f) => f.mcpReference?.server === reference.server && f.mcpReference.id === reference.id
      )
    ) {
      setNotice('MCP 引用已添加')
      return false
    }
    const reservedSize = maxTextAttachmentBytes
    if (
      files.length >= maxAttachments ||
      files.reduce((n, f) => n + f.preview.size, 0) + reservedSize > maxTotalAttachmentBytes ||
      files
        .filter((f) => !f.payload || isTextAttachmentName(f.payload.name))
        .reduce((n, f) => n + f.preview.size, 0) +
        reservedSize >
        maxTotalTextAttachmentBytes
    ) {
      setNotice('MCP 引用需预留 32 KiB；请移除其他大文本引用')
      return false
    }
    const { server, kind, id } = reference
    const next: DraftAttachment[] = [
      ...files,
      {
        mcpReference: reference,
        preview: {
          name: item.name,
          size: reservedSize,
          mediaType: 'text/plain',
          mcpReference: { server, kind, id },
        },
      },
    ]
    draftRef.current = { ...draftRef.current, files: next }
    setAttachments(next)
    requestAnimationFrame(() => promptRef.current?.focus())
    return true
  }
  function commandEnabled(id: ShortcutCommand) {
    if (id === 'files') return workspaceAvailable
    if (id === 'new') return !busy && !creating && !attachmentBusy
    if (id === 'compact') return !disabled && !!current
    if (id === 'settings') return !busy && !approvalBusy
    return true
  }
  function runShortcut(id: ShortcutCommand) {
    if (!commandEnabled(id)) return
    switch (id) {
      case 'new':
        void newChat().catch(fail)
        break
      case 'files':
        openWorkspace()
        break
      case 'settings':
        setSettingsRequest({ seq: Date.now() })
        break
      case 'compact': {
        if (!current || (panel === 'files' && !confirmArtifact())) return
        artifactDirty.current = false
        setPanel('context')
        setCompactRequest({ session: current.id, seq: Date.now() })
        break
      }
      case 'memory':
      case 'tools':
      case 'skill':
        setExtension({ kind: id === 'skill' ? 'skills' : id, seq: Date.now() })
        break
    }
  }
  const shortcuts = useComposerShortcuts({
    session: current?.id,
    text: prompt,
    caret,
    composing,
    hasSelection,
    isCurrent: () => {
      const input = promptRef.current
      return (
        currentRef.current?.id === current?.id &&
        draftRef.current.text === prompt &&
        input?.value === prompt &&
        input.selectionStart === caret &&
        input.selectionEnd === caret
      )
    },
    disabled: inputDisabled || attachmentBusy,
    workspaceAvailable,
    enabledCommand: commandEnabled,
    onReference: addWorkspaceReference,
    onCommand: runShortcut,
    onSkill: (skill) => addSkillReference(current?.id, skill),
    onText: (text, nextCaret) => {
      draftRef.current = { ...draftRef.current, text }
      pendingCaret.current = {
        session: current?.id,
        text,
        caret: nextCaret,
        interaction: composerInteraction.current,
      }
      setPrompt(text)
      setCaret(nextCaret)
    },
  })
  cancelComposerSelection.current = shortcuts.cancelSelection
  useEffect(() => {
    setHasSelection(false)
    setCaret(prompt.length)
    setComposing(false)
    setCompactRequest(undefined)
  }, [current?.id])
  function openWorkspace() {
    if (panel === 'files' && !confirmArtifact()) return
    artifactDirty.current = false
    setFilesTab('workspace')
    setPanel('files')
  }
  async function attachFiles(list: File[]) {
    if (!list.length || inputDisabled || attachmentLock.current) return
    const session = currentRef.current
    if (!session) return
    attachmentLock.current = true
    setAttachmentBusy(true)
    try {
      const result = await prepareAttachments(
        draftRef.current.files,
        list,
        session.model?.supportsImages === true
      )
      if (currentRef.current?.id === session.id) {
        draftRef.current = { ...draftRef.current, files: result }
        setAttachments(result)
      } else if (drafts.current.has(session.id)) {
        drafts.current.set(session.id, {
          text: drafts.current.get(session.id)?.text ?? '',
          files: result,
        })
        setNotice('附件已保留在原会话草稿')
      }
    } catch (error) {
      fail(error)
    } finally {
      attachmentLock.current = false
      setAttachmentBusy(false)
      setDropActive(false)
    }
  }
  useEffect(() => {
    artifactDirty.current = false
    setPanelState(null)
    setArtifactTarget(undefined)
    setFilesTab('artifacts')
  }, [current?.id])
  const streamingEntries = live ? liveEntries(live) : []
  const liveArtifactSignal = streamingEntries
    .flatMap((entry) => {
      const artifact = savedWebArtifact(entry)
      return artifact ? [artifact.id + ':' + artifact.version] : []
    })
    .join(',')
  const artifactPulse =
    panel === 'files' && filesTab === 'artifacts' ? sessionActivity.pulse?.observedAt : undefined
  useEffect(() => {
    if (!current?.id) return
    const session = current.id
    const abort = new AbortController()
    void api<ArtifactMeta[]>(path(session) + '/artifacts', undefined, abort.signal)
      .then((items) => {
        if (!abort.signal.aborted) setArtifactCatalog({ session, items })
      })
      .catch(() => {})
    return () => abort.abort()
  }, [
    current?.id,
    current?.history.length,
    current?.historyPage?.total,
    busy,
    liveArtifactSignal,
    artifactRefresh,
    artifactPulse,
  ])
  useEffect(() => {
    const close = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('[role="dialog"]')) setPanel(null)
    }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [panel])
  useEffect(() => {
    setAllAttachments([])
    setAttachmentError('')
    if (panel !== 'files' || !current?.id || !current.historyPage?.hasAttachments) return
    const abort = new AbortController()
    void api<AttachmentView[]>(path(current.id) + '/history-attachments', undefined, abort.signal)
      .then((items) => {
        if (!abort.signal.aborted) setAllAttachments(items)
      })
      .catch((error) => {
        if (!abort.signal.aborted) setAttachmentError(error.message)
      })
    return () => abort.abort()
  }, [panel, current?.id, current?.historyPage?.total, current?.historyPage?.hasAttachments])
  const attachmentEntries = current?.historyPage
    ? allAttachments
    : (current?.history.flatMap((entry) => entry.attachments ?? []) ?? [])
  const hasAttachments = current?.historyPage?.hasAttachments ?? !!attachmentEntries.length
  const empty = !current?.history.length && !busy && !userText
  const lastAnswerIndex =
    current?.historyPage?.lastAnswerIndex ??
    current?.history.findLastIndex((entry) => entry.role === 'assistant' || entry.role === 'user')
  // 仅从已确认的一轮结束边界分支；分页看不到下一问题时不猜测历史边界。
  const replyForkBoundaries = new Map<number, number | undefined>()
  let nextQuestion: number | undefined
  let canForkReply = !visibleWindow?.next
  for (let index = visibleEntries.length - 1; index >= 0; index--) {
    const entry = visibleEntries[index]
    if (entry.role === 'user') {
      nextQuestion = entry.messageIndex
      canForkReply = nextQuestion !== undefined
    } else if (entry.role === 'assistant' && canForkReply) {
      if (nextQuestion !== undefined || lastAnswerIndex === historyStart + index)
        replyForkBoundaries.set(index, nextQuestion)
      canForkReply = false
    }
  }
  const versions = current?.responseVersions
  const versionIndex = versions && current ? versions.sessions.indexOf(current.id) : -1
  const actionable = !!current && !current.archived && !current.readOnly
  const displayedApprovals =
    !busy && actionable && current?.state.status === 'awaiting'
      ? (current.state.approvals ?? [])
      : []
  const pendingApprovals = displayedApprovals.some((approval) => approval.decision === undefined)
  useEffect(() => {
    if (!approvalTarget || current?.id !== approvalTarget.session) return
    if (current.state.id !== approvalTarget.run || !pendingApprovals) {
      setApprovalTarget(undefined)
      setNotice('审批状态已变化，请查看当前会话。')
      return
    }
    const frame = requestAnimationFrame(() => {
      stopScroll()
      const region = document.getElementById('approval')
      region?.focus({ preventScroll: true })
      region?.scrollIntoView({ block: 'nearest' })
      setApprovalTarget(undefined)
    })
    return () => cancelAnimationFrame(frame)
  }, [approvalTarget, current?.id, current?.state.id, pendingApprovals, stopScroll])

  const baseNotice =
    !busy && current
      ? runNotice(current.state) ||
        (current.state.status === 'idle' && (!notice || notice === '运行状态已同步')
          ? deliveredNotice(current.runs?.[0]) || notice
          : notice)
      : notice
  const repairUsed = busy
    ? !!streamRun.current &&
      (repairRun === streamRun.current ||
        current?.state.completionRepair?.run === streamRun.current)
    : current?.state.completionRepair?.run === current?.state.id && !!current?.state.id
  const displayNotice = repairUsed
    ? [baseNotice, '自动补救已使用 1/1'].filter(Boolean).join(' · ')
    : baseNotice
  const runAction =
    busy || (actionable && current?.state.status === 'running')
      ? 'stop'
      : actionable && mustAbandon
        ? 'abandon'
        : actionable &&
            (current?.state.status === 'paused' ||
              (current?.state.status === 'awaiting' && !pendingApprovals))
          ? 'resume'
          : actionable &&
              (current?.state.status === 'awaiting' || current?.state.status === 'reconcile')
            ? 'abandon'
            : 'send'
  const selectedSearchMode = searchMode ?? listing?.search?.mode ?? 'auto'
  const searchModeLabels = {
    auto: '自动联网',
    on:
      listing?.search?.provider === 'native' && current?.model?.nativeSearch
        ? '开启联网'
        : '允许网页读取',
    off: '关闭联网',
  }
  const reasoningLabels: Record<string, string> = {
    none: '关闭',
    minimal: '最低',
    low: '低',
    medium: '中',
    high: '高',
    xhigh: '极高',
    max: '最大',
  }
  const reasoningLabel = reasoning ? (reasoningLabels[reasoning] ?? reasoning) : '默认'
  const newModelLabel =
    current?.model?.label ?? listing?.profiles?.find((p) => p.id === chosenProfile)?.label ?? '默认'
  const newModelSummary =
    newModelLabel + (current?.preset && current.preset !== 'general' ? ' · ' + current.preset : '')
  const hasDraft = !!prompt.trim() || attachments.length > 0
  const sendSupplement = queueable && hasDraft && (runAction === 'stop' || runAction === 'resume')
  const primaryAction = sendSupplement ? 'queue' : runAction
  const resumeLabel = current?.state.truncated && !current.state.budgetReason ? '继续生成' : '恢复'
  const primaryLabel =
    primaryAction === 'queue'
      ? '发送补充消息'
      : primaryAction === 'stop'
        ? '停止'
        : primaryAction === 'resume'
          ? resumeLabel
          : primaryAction === 'abandon'
            ? '放弃'
            : '发送消息'
  const showStop = sendSupplement && runAction === 'stop'
  const showResume = sendSupplement && runAction === 'resume'
  const showAbandon = runAction === 'resume'
  const showRunControls = showStop || showResume || showAbandon
  const submitting = primaryAction === 'send' || primaryAction === 'queue'
  const composerHint =
    runAction === 'stop'
      ? '正在生成，可点击停止'
      : runAction === 'abandon'
        ? current?.state.status === 'reconcile'
          ? '结果待核实，请确认后放弃'
          : mustAbandon
            ? '请核实原因后放弃任务'
            : '请先处理工具审批'
        : runAction === 'resume'
          ? '运行已暂停，可恢复或放弃'
          : current?.archived
            ? '会话已归档，请取消归档'
            : current?.readOnly
              ? '历史会话仅查看'
              : !current
                ? '请先配置可用模型'
                : chatMode === 'agent'
                  ? '给 Agent Workbench 发送任务'
                  : '给 Agent Workbench 发送消息'
  const liveActivity = runActivitySchema.safeParse(
    (live?.metadata as { activity?: unknown } | undefined)?.activity
  )
  const activity = busy
    ? liveActivity.success && liveActivity.data.run === streamRun.current
      ? liveActivity.data
      : undefined
    : current?.state.activity?.run === current?.state.id
      ? current?.state.activity
      : undefined
  const currentTurnStart =
    (current?.history.findLastIndex((entry) => entry.role === 'user') ?? -1) +
    (current?.historyPage?.start ?? 0)
  const hiddenCalls = new Set([
    ...displayedApprovals.map((approval) => approval.toolCallId),
    ...(!userText ? streamingEntries.flatMap((entry) => (entry.callId ? [entry.callId] : [])) : []),
  ])

  const submit = () => {
    pendingCaret.current = undefined
    shortcuts.cancelSelection()
    const text = draftRef.current.text.trim(),
      files = draftRef.current.files
    const session = currentRef.current
    // 草稿提交和主按钮共用此入口。复核最新会话/审批，而不是只信任本次渲染。
    if (
      (!text && !files.length) ||
      inputDisabled ||
      attachmentBusy ||
      attachmentLock.current ||
      controlLock.current ||
      approvalBusy ||
      !session ||
      session.id !== current?.id ||
      session.archived ||
      session.readOnly ||
      ['awaiting', 'reconcile'].includes(session.state.status) ||
      (session.state.status === 'paused' &&
        ['budget-unknown', 'continuation-review'].includes(
          session.state.budgetReason ?? session.state.reason ?? ''
        )) ||
      (busyRef.current && streamedApproval.current)
    )
      return
    if (queueRef.current.length >= MAX_QUEUE) {
      setNotice('待发送队列最多 6 条，请先取消或发送已有消息')
      return
    }
    if (queueable || busyRef.current) {
      changeQueue((items) => [
        ...items,
        {
          id: crypto.randomUUID(),
          session: session.id,
          text,
          files,
          searchMode: searchMode ?? listing?.search?.mode ?? 'auto',
          chatMode,
          reasoning,
          auto:
            ownedSend.current &&
            session.state.status !== 'paused' &&
            !stopIntent.current &&
            !items.some((item) => item.session === session.id && !item.auto),
        },
      ])
    }
    draftRef.current = { text: '', files: [] }
    setPrompt('')
    setAttachments([])
    if (queueable || busyRef.current) return
    showLatest()
    void drive('send', text, undefined, files).catch(fail)
  }
  const [editingQueue, setEditingQueue] = useState<{ id: string; text: string }>()
  const closeQueueEditor = () => {
    editingQueueRef.current = undefined
    setEditingQueue(undefined)
  }
  const editQueued = (item: QueuedMessage) => {
    editingQueueRef.current = item.id
    setEditingQueue({ id: item.id, text: item.text })
  }
  const reclaimReferenceDraft = (item: QueuedMessage) => {
    if (
      item.uncertain ||
      !item.referenceRejected ||
      item.session !== currentRef.current?.id ||
      inputDisabled ||
      busyRef.current
    )
      return
    if (
      (draftRef.current.text.trim() || draftRef.current.files.length) &&
      !confirm('用退回的消息替换当前未发送草稿？')
    )
      return
    changeQueue((items) => items.filter((entry) => entry.id !== item.id))
    draftRef.current = { text: item.text, files: item.files }
    setPrompt(item.text)
    setAttachments(item.files)
    setNotice('请移除已过期的引用并重新选择文件，再明确发送')
    requestAnimationFrame(() => promptRef.current?.focus())
  }
  const sendQueued = (item: QueuedMessage) => {
    const session = currentRef.current
    if (
      busyRef.current ||
      !session ||
      session.id !== item.session ||
      session.state.status !== 'idle' ||
      session.archived ||
      session.readOnly
    )
      return
    if (
      item.uncertain &&
      !confirm('上次请求是否被服务端接收尚不明确。请先检查执行记录；确认仍要发送这条消息？')
    )
      return
    changeQueue((items) => items.filter((entry) => entry.id !== item.id))
    void drive('send', item.text, session, item.files, { ...item, auto: false }).catch(fail)
  }
  const detailContent =
    panel && current ? (
      <>
        {' '}
        <div
          role="separator"
          aria-label="调整详情宽度"
          aria-orientation="vertical"
          aria-valuemin={320}
          aria-valuemax={520}
          aria-valuenow={panelWidth}
          tabIndex={0}
          className="absolute inset-y-0 -left-1 hidden w-2 cursor-col-resize lg:block"
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
              e.preventDefault()
              setPanelWidth((v) =>
                Math.max(320, Math.min(520, v + (e.key === 'ArrowLeft' ? 20 : -20)))
              )
            }
          }}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId)
          }}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId))
              setPanelWidth(Math.max(320, Math.min(520, window.innerWidth - e.clientX)))
          }}
        />
        <div className="flex h-[52px] shrink-0 items-center justify-between border-b px-4 text-sm font-semibold">
          <span>
            {panel === 'plan' ? '任务计划' : panel === 'files' ? '文件与产物' : '运行详情'}
          </span>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="关闭运行详情"
            onClick={() => setPanel(null)}
          >
            <X size={16} />
          </Button>
        </div>
        {panel !== 'plan' && panel !== 'files' && (
          <div className="flex gap-1 border-b p-2" role="group" aria-label="运行详情分类">
            {(
              [
                ['run', '执行记录'],
                ['usage', 'Token 用量'],
                ['context', '上下文'],
              ] as const
            ).map(([id, label]) => (
              <Button
                key={id}
                size="sm"
                variant="ghost"
                className={
                  'rounded-none border-b-2 ' +
                  (panel === id ? 'border-primary' : 'border-transparent')
                }
                aria-pressed={panel === id}
                onClick={() => setPanel(id)}
              >
                {label}
              </Button>
            ))}
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-auto">
          {panel === 'files' ? (
            <div className="p-4 space-y-3">
              {workspaceAvailable && (
                <div className="flex gap-1 border-b" role="group" aria-label="文件分类">
                  <Button
                    size="sm"
                    variant="ghost"
                    className={
                      'rounded-none border-b-2 ' +
                      (filesTab === 'artifacts' ? 'border-primary' : 'border-transparent')
                    }
                    aria-pressed={filesTab === 'artifacts'}
                    onClick={() => setFilesTab('artifacts')}
                  >
                    产物与附件
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className={
                      'rounded-none border-b-2 ' +
                      (filesTab === 'workspace' ? 'border-primary' : 'border-transparent')
                    }
                    aria-pressed={filesTab === 'workspace'}
                    onClick={() => {
                      if (confirmArtifact()) {
                        artifactDirty.current = false
                        setArtifactTarget(undefined)
                        setFilesTab('workspace')
                      }
                    }}
                  >
                    工作区
                  </Button>
                </div>
              )}
              {(!!current.gitReviewCount || (workspaceAvailable && filesTab === 'workspace')) && (
                <GitReviewPanel
                  key={current.id}
                  session={current.id}
                  revision={
                    current.gitReviewCount +
                    ':' +
                    current.state.status +
                    ':' +
                    current.runs?.[0]?.updatedAt
                  }
                  canRefresh={workspaceAvailable}
                />
              )}
              {workspaceAvailable && filesTab === 'workspace' ? (
                <WorkspaceBrowser
                  key={current.id}
                  session={current.id}
                  label={current.workspaceInfo!.label}
                  canReference={!inputDisabled && !attachmentBusy}
                  onReference={addWorkspaceReference}
                />
              ) : (
                <>
                  {!!current.fileChangeCount && (
                    <FileChanges
                      key={current.id}
                      session={current.id}
                      revision={current.fileChangeCount + ':' + current.state.status}
                    />
                  )}
                  {attachmentError && <p role="alert">{attachmentError}</p>}
                  {attachmentEntries.map((file, i) => (
                    <details key={i} className="rounded-lg border p-2 text-xs">
                      <summary>
                        {file.workspaceReference?.path ?? file.name} · {Math.ceil(file.size / 1024)}{' '}
                        KB{' '}
                        {file.workspaceReference
                          ? '· 引用快照'
                          : file.artifactReference
                            ? '· 产物引用快照 v' + file.artifactReference.version
                            : ''}
                      </summary>
                      {file.image && (
                        <img src={file.image} alt={file.name} className="max-w-full" />
                      )}
                      {file.textPreview && (
                        <pre className="whitespace-pre-wrap break-words">{file.textPreview}</pre>
                      )}
                    </details>
                  ))}
                  {hasArtifacts && (
                    <ArtifactDialog
                      key={current.id}
                      session={current.id}
                      canReference={
                        !inputDisabled && !attachmentBusy && !current.readOnly && !current.archived
                      }
                      onReference={(file) => addArtifactReference(current.id, file)}
                      editable={
                        !busy &&
                        !current.readOnly &&
                        !current.archived &&
                        current.state.status === 'idle'
                      }
                      items={artifactItems}
                      request={artifactTarget?.session === current.id ? artifactTarget : undefined}
                      onRefresh={() => setArtifactRefresh((value) => value + 1)}
                      onDirtyChange={(v) => {
                        artifactDirty.current = v
                      }}
                    />
                  )}
                  {!hasArtifacts &&
                    !hasAttachments &&
                    !current.fileChangeCount &&
                    !current.gitReviewCount && (
                      <p className="text-xs text-muted-foreground">暂无产物或附件。</p>
                    )}
                </>
              )}
            </div>
          ) : panel === 'plan' ? (
            <div className="space-y-3 p-4">
              {current.plan?.map((i) => (
                <div key={i.id} className="flex gap-2 text-sm">
                  <span className="text-muted-foreground">{statusName(i.status)}</span>
                  <span>{i.title}</span>
                </div>
              ))}
            </div>
          ) : panel === 'run' ? (
            <RunInspector
              session={current}
              target={runTarget?.session === current.id ? runTarget : undefined}
              onChild={(id) => void select(id).catch(fail)}
            />
          ) : (
            <UsagePanel
              key={current.id}
              usage={usage}
              sessionId={current.id}
              sessionStatus={current.state.status}
              projectionKey={
                disabled
                  ? undefined
                  : [
                      current.updated,
                      current.model?.id,
                      current.jobs?.some((job) => ['running', 'interrupted'].includes(job.status)),
                    ].join(':')
              }
              section={panel === 'context' ? 'context' : 'usage'}
              disabled={disabled}
              compactRequest={
                compactRequest?.session === current.id ? compactRequest.seq : undefined
              }
              onCompactRequestHandled={() => setCompactRequest(undefined)}
              chatMode={chatMode}
              onContextSettings={() => {
                setPanel(null)
                setSettingsRequest({ seq: Date.now(), tab: 'context' })
              }}
              onReset={async () => {
                const id = currentRef.current?.id
                if (!id || busyRef.current) return false
                try {
                  const result = await api<Session & { change: unknown }>(
                    paged(path(id) + '/context/reset'),
                    { confirmed: true }
                  )
                  if (currentRef.current?.id === id) {
                    update(result)
                    setNotice(
                      result.change ? '已撤销派生投影，原始历史和归档保留' : '没有已保存的投影'
                    )
                  }
                  return !!result.change
                } catch (error) {
                  if (currentRef.current?.id === id) fail(error)
                  return false
                }
              }}
              onCompact={async () => {
                const id = currentRef.current?.id
                if (!id || busyRef.current) return false
                try {
                  const result = await api<Session & { change: unknown }>(
                    paged(path(id) + '/compact'),
                    { chatMode }
                  )
                  if (currentRef.current?.id === id) {
                    update(result)
                    setNotice(
                      result.change
                        ? '上下文压缩成功，原始历史保留'
                        : contextNoReduction + contextNextStep
                    )
                  }
                  return !!result.change
                } catch (e) {
                  if (currentRef.current?.id === id) fail(e)
                  return false
                }
              }}
            />
          )}
        </div>
      </>
    ) : null
  return (
    <div className="flex h-dvh overflow-hidden bg-background text-foreground">
      <SessionSidebar
        listing={listing}
        current={current}
        busy={busy || creating || attachmentBusy}
        open={sidebar}
        collapsed={desktopCollapsed}
        onSearch={() => {
          setSearchArchived(false)
          setSearchOpen(true)
        }}
        activity={sessionActivity.pulse?.sessions}
        activityStale={
          sessionActivity.stale ||
          !!listing?.sessions.some(
            (s) => !Object.hasOwn(sessionActivity.pulse?.sessions ?? {}, s.id)
          )
        }
        onExtensions={() => {
          setSidebar(false)
          setExtension({ kind: 'tools', seq: Date.now() })
        }}
        footer={
          <ThemeManager
            extensionThemes={listing?.harness?.themes}
            settings={(theme) => (
              <SettingsDialog
                {...theme}
                disabled={busy || approvalBusy}
                request={settingsRequest?.seq}
                requestTab={settingsRequest?.tab}
                browserReminder={sessionActivity.browserState}
                onToggleReminder={sessionActivity.toggleBrowser}
                onRequestHandled={() => setSettingsRequest(undefined)}
                onImport={importSession}
                onArchive={() => {
                  setSearchArchived(true)
                  setSearchOpen(true)
                }}
                onSaved={async () => {
                  const updated = await list()
                  if (currentRef.current) await reload(currentRef.current.id)
                  else if (updated.defaultProfile) await newChat()
                }}
              />
            )}
          />
        }
        profile={chosenProfile}
        workspace={chosenWorkspace}
        query={query}
        archived={archived}
        onClose={() => {
          setSidebar(false)
          if (matchMedia('(min-width: 768px)').matches) setDesktopCollapsed(true)
        }}
        onWorkspace={(id) => {
          workspaceChoice.current = id
          setChosenWorkspace(id)
        }}
        onProfile={(id) => {
          profileChoice.current = id
          setChosenProfile(id)
        }}
        onQuery={setQuery}
        onArchived={setArchived}
        onCreate={() => void newChat().catch(fail)}
        onSelect={(id) => void select(id).catch(fail)}
        onAction={sessionAction}
      />
      <SessionSearch
        initialArchived={searchArchived}
        open={searchOpen}
        onOpen={setSearchOpen}
        onSelect={(id, locator) => void select(id, locator).catch(fail)}
        busy={busy}
        onRestore={(session) => sessionAction(session, 'archive')}
      />
      <MemoryDialog
        current={current}
        requested={extension?.kind === 'memory' ? extension.seq : undefined}
      />
      {sessionActivity.reminders.length > 0 && (
        <div
          aria-label="会话提醒"
          role="status"
          aria-live="polite"
          className={
            'fixed bottom-40 left-3 right-3 z-40 max-w-sm space-y-2 rounded-xl border bg-card p-3 shadow-md md:right-auto ' +
            (desktopCollapsed ? 'md:left-4' : 'md:left-[272px]')
          }
        >
          {sessionActivity.reminders.slice(0, 3).map((item) => (
            <div key={item.key} className="flex items-center justify-between gap-2">
              <p className="text-sm font-medium">{reminderText[item.kind]}</p>
              <Button
                size="sm"
                variant="outline"
                disabled={busy || creating || controlBusy || approvalBusy || attachmentBusy}
                onClick={async () => {
                  if (await navigateReminder(item)) sessionActivity.dismiss(item.key)
                }}
              >
                {item.kind === 'approval' ? '处理审批' : '查看会话'}
              </Button>
            </div>
          ))}
          {sessionActivity.reminders.length > 3 && (
            <p className="text-xs text-muted-foreground">
              另有 {sessionActivity.reminders.length - 3} 项会话提醒
            </p>
          )}
          <Button
            size="sm"
            variant="ghost"
            aria-label="关闭会话提醒"
            onClick={sessionActivity.clearReminders}
          >
            关闭
          </Button>
        </div>
      )}
      <ToolManager
        session={current?.id}
        request={
          extension?.kind === 'tools' || extension?.kind === 'skills' ? extension.seq : undefined
        }
        initialTab={extension?.kind === 'skills' ? 'skills' : undefined}
        onSkill={addSkillReference}
        onMcp={addMcpReference}
      />
      <SessionLineageDialog
        session={lineageSession}
        current={current?.id}
        busy={busy || creating || attachmentBusy || approvalBusy || controlBusy}
        onClose={() => setLineageSession(undefined)}
        onNavigate={async (id) => {
          try {
            await select(id)
            return currentRef.current?.id === id
          } catch (error) {
            fail(error)
            return false
          }
        }}
      />
      <main className="flex min-w-0 flex-1 flex-col">
        <header className={'aw-header ' + (empty ? 'border-transparent' : '')}>
          <div className="flex min-w-0 items-center gap-2">
            <Button
              id="open-sidebar"
              size="icon-sm"
              variant="ghost"
              aria-label="打开侧栏"
              className={desktopCollapsed ? 'aw-action' : 'aw-action md:hidden'}
              onClick={() => {
                setDesktopCollapsed(false)
                setSidebar(matchMedia('(max-width: 767px)').matches)
              }}
            >
              <PanelLeft size={17} />
            </Button>
            {desktopCollapsed && (
              <Button
                className="aw-action hidden md:inline-flex"
                size="icon-sm"
                variant="ghost"
                title="新对话"
                aria-label="新对话"
                disabled={busy || creating || attachmentBusy}
                onClick={() => void newChat().catch(fail)}
              >
                <MessageSquarePlus size={16} />
              </Button>
            )}
            <div className={'min-w-0 ' + (empty ? 'sr-only' : '')}>
              <h1
                id="title"
                className="truncate text-[15px] font-medium"
                title={current?.title ?? 'Agent Workbench'}
              >
                {current?.title ?? 'Agent Workbench'}
              </h1>
              {current && !empty ? (
                <ModelSwitch
                  key={current.id}
                  session={current}
                  profiles={listing?.profiles ?? []}
                  disabled={busy || creating || attachmentBusy || approvalBusy || controlBusy}
                  onSwitch={(profile) => switchSessionModel(current.id, profile)}
                />
              ) : (
                <p id="model" className="truncate text-xs text-muted-foreground">
                  {current?.model
                    ? current.model.provider + ' / ' + current.model.model
                    : listing
                      ? listing.model.provider + ' / ' + listing.model.id
                      : '连接本地模型…'}
                  {current?.readOnly ? ' · 只读' : ''}
                </p>
              )}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-0.5 md:gap-1">
            {current && (!empty || current.parentSession) && (
              <Button
                size="icon-sm"
                className="aw-action"
                variant="ghost"
                aria-label="会话分支历史"
                title="会话分支历史"
                disabled={busy || creating || attachmentBusy || approvalBusy || controlBusy}
                onClick={() => setLineageSession(current.id)}
              >
                <GitBranch size={16} />
              </Button>
            )}
            {!!current?.plan?.length && (
              <Button
                aria-label="任务计划"
                title="任务计划"
                size="icon-sm"
                className="aw-action"
                variant={panel === 'plan' ? 'secondary' : 'ghost'}
                onClick={() => setPanel((v) => (v === 'plan' ? null : 'plan'))}
              >
                <ListTodo size={16} />
              </Button>
            )}
            {((!empty &&
              (hasArtifacts ||
                hasAttachments ||
                !!current?.fileChangeCount ||
                !!current?.gitReviewCount)) ||
              panel === 'files') && (
              <Button
                aria-label="会话产物"
                title="文件与产物"
                size="icon-sm"
                className="aw-action"
                variant={panel === 'files' ? 'secondary' : 'ghost'}
                onClick={() => setPanel((v) => (v === 'files' ? null : 'files'))}
              >
                <Files size={16} />
              </Button>
            )}
            {!empty && (
              <Button
                aria-label="运行详情"
                title="运行详情"
                size="icon-sm"
                className="aw-action"
                variant={panel && panel !== 'plan' && panel !== 'files' ? 'secondary' : 'ghost'}
                onClick={() => setPanel((v) => (v && v !== 'plan' && v !== 'files' ? null : 'run'))}
              >
                <ListTree size={16} />
              </Button>
            )}
            {!empty && current && (
              <SessionMenu
                header
                session={{ ...current, compatible: !current.readOnly }}
                busy={busy}
                onAction={sessionAction}
              />
            )}
          </div>
        </header>
        <div className="relative flex min-h-0 flex-1">
          <section
            id="chat-view"
            className={
              'flex min-w-0 flex-1 flex-col ' +
              (empty ? 'justify-center-safe overflow-y-auto pt-5 pb-[11vh]' : '')
            }
          >
            <div
              id="conversation"
              ref={scrollRef}
              role="log"
              aria-live="polite"
              className={
                empty
                  ? 'shrink-0 overflow-visible px-4 pb-5'
                  : 'min-h-0 flex-1 overflow-y-auto px-4 py-6'
              }
            >
              <div ref={contentRef}>
                {empty && <Welcome ready={Boolean(current)} />}
                {current?.runs?.[0]?.children?.length ? (
                  <div className="aw-content aw-surface mb-3 p-3">
                    <h2 className="text-sm font-medium">子 Agent（只读）</h2>
                    {current.runs[0].children.map((child) => (
                      <button
                        key={child.session}
                        type="button"
                        disabled={busy}
                        onClick={() => void select(child.session)}
                        className="mt-1 block text-xs underline"
                      >
                        {child.session.slice(0, 8)} · {statusName(child.status)}
                      </button>
                    ))}
                  </div>
                ) : null}
                {current?.jobs?.length ? (
                  <div className="aw-content aw-surface mb-3 p-3">
                    <h2 className="text-sm font-medium">后台任务</h2>
                    {current.jobs.slice(0, 10).map((job) => (
                      <details key={job.id} className="mt-2 text-xs">
                        <summary>
                          {job.name} · {statusName(job.status)}
                        </summary>
                        {job.output != null && (
                          <pre className="max-h-48 overflow-auto whitespace-pre-wrap">
                            {JSON.stringify(job.output, null, 2)}
                          </pre>
                        )}
                        {job.status === 'running' && !current.readOnly && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => void cancelJob(job.id)}
                          >
                            停止命令
                          </Button>
                        )}
                      </details>
                    ))}
                  </div>
                ) : null}
                {current?.plan?.length && panel !== 'plan' && panel !== 'run' ? (
                  <div className="aw-content mb-4 md:px-6" aria-label="当前执行计划">
                    <Task>
                      <TaskTrigger title="当前执行计划">
                        <button type="button" className="text-sm font-medium">
                          执行计划 · {current.plan.filter((i) => i.status === 'succeeded').length}/
                          {current.plan.length}
                        </button>
                      </TaskTrigger>
                      <TaskContent>
                        {current.plan.map((i) => (
                          <TaskItem key={i.id}>
                            <span className="mr-2 text-xs text-muted-foreground">
                              {statusName(i.status)}
                            </span>
                            {i.title}
                          </TaskItem>
                        ))}
                      </TaskContent>
                    </Task>
                  </div>
                ) : null}
                <div id="messages" className="aw-content aw-message-list md:px-6">
                  {visibleWindow?.previous && (
                    <Button
                      variant="ghost"
                      className="mx-auto flex"
                      disabled={historyLoading || busy}
                      onClick={() => void readHistory('previous')}
                    >
                      加载更早消息
                    </Button>
                  )}
                  {current &&
                    visibleEntries.map((entry, index) =>
                      entry.callId &&
                      hiddenCalls.has(entry.callId) &&
                      historyStart + index >= currentTurnStart ? null : (
                        <Message
                          entry={entry}
                          historyId={'history-' + (historyStart + index)}
                          searchTarget={visibleWindow?.matchIndex === historyStart + index}
                          sessionId={current.id}
                          webArtifact={verifiedWebArtifact(entry, artifactItems)}
                          onPreviewArtifact={(item) => openWebArtifact(current.id, item)}
                          key={current.id + ':' + (historyStart + index)}
                          onBranch={
                            !busy &&
                            !current.readOnly &&
                            !current.archived &&
                            current.state.status === 'idle'
                              ? entry.role === 'user' && entry.messageIndex !== undefined
                                ? () => void forkSession(current.id, entry.messageIndex)
                                : entry.role === 'assistant' && replyForkBoundaries.has(index)
                                  ? () =>
                                      void forkSession(
                                        current.id,
                                        replyForkBoundaries.get(index),
                                        'continue'
                                      )
                                  : undefined
                              : undefined
                          }
                          versions={
                            !busy &&
                            versionIndex >= 0 &&
                            versions &&
                            entry.role === 'assistant' &&
                            lastAnswerIndex === historyStart + index
                              ? {
                                  index: versionIndex,
                                  count: versions.sessions.length,
                                  onSelect: (next) =>
                                    void select(versions.sessions[next]).catch(fail),
                                }
                              : undefined
                          }
                          onRetry={
                            !busy &&
                            !current.readOnly &&
                            !current.archived &&
                            current.state.status === 'idle' &&
                            entry.role === 'assistant' &&
                            lastAnswerIndex === historyStart + index
                              ? () => {
                                  if (versions && versionIndex >= 0)
                                    void forkSession(
                                      versions.origin.session,
                                      versions.origin.messageIndex,
                                      'retry'
                                    )
                                  else {
                                    const previous =
                                      current.historyPage?.lastUserMessageIndex ??
                                      current.history
                                        .slice(0, index)
                                        .findLast((x) => x.role === 'user')?.messageIndex
                                    if (previous !== undefined)
                                      void forkSession(current.id, previous, 'retry')
                                  }
                                }
                              : undefined
                          }
                        />
                      )
                    )}
                  {visibleWindow?.next && (
                    <div className="flex justify-center gap-2">
                      <Button
                        variant="ghost"
                        disabled={historyLoading || busy}
                        onClick={() => void readHistory('next')}
                      >
                        加载更新消息
                      </Button>
                      <Button variant="ghost" onClick={showLatest}>
                        跳到最新消息
                      </Button>
                    </div>
                  )}
                  {userText && (
                    <Message
                      entry={{ role: 'user', text: userText, attachments: sentAttachments }}
                      streaming
                    />
                  )}
                  {streamingEntries.map((e, i) => (
                    <Message
                      entry={e}
                      key={'live-' + i}
                      streaming
                      sessionId={current?.id}
                      webArtifact={verifiedWebArtifact(e, artifactItems)}
                      onPreviewArtifact={
                        current ? (item) => openWebArtifact(current.id, item) : undefined
                      }
                    />
                  ))}
                  {displayedApprovals.length > 0 && (
                    <div
                      id="approval"
                      tabIndex={-1}
                      aria-label="待处理的工具审批"
                      className="aw-trace space-y-1.5"
                    >
                      {displayedApprovals.map((approval) =>
                        approval.tool === 'ask_user' ? (
                          <QuestionCard
                            key={approval.id}
                            approval={approval}
                            busy={approvalBusy || controlBusy}
                            onReply={(allow, answer) => void approve(approval.id, allow, answer)}
                          />
                        ) : (
                          <ApprovalCard
                            key={approval.id}
                            approval={approval}
                            busy={approvalBusy || controlBusy}
                            onReply={(allow) => void approve(approval.id, allow)}
                          />
                        )
                      )}
                    </div>
                  )}
                  {(busy || current?.state.status === 'running') && (
                    <ActivityStatus activity={activity} />
                  )}
                </div>
              </div>
            </div>
            {!empty && !isAtBottom && (
              <div className="relative h-0">
                <Button
                  variant="outline"
                  size="icon"
                  className="absolute bottom-3 left-1/2 z-10 -translate-x-1/2 rounded-full bg-card shadow-sm"
                  aria-label="滚动到底部"
                  onClick={showLatest}
                >
                  <ArrowDown size={17} />
                </Button>
              </div>
            )}
            <div className="shrink-0 px-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
              {sessionQueue.length > 0 && (
                <section
                  aria-label="待发送队列"
                  className="aw-content mb-2 max-h-52 overflow-auto rounded-xl border bg-card p-3 text-sm"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <strong>待发送 · {sessionQueue.length} 条</strong>
                    <span className="text-xs text-muted-foreground">
                      {sessionQueue.every((item) => item.auto)
                        ? '本轮安全完成后按顺序发送'
                        : '已暂停自动发送 · 核实后手动发送'}
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    队列仅保留在当前页面，刷新不自动重发。
                  </p>
                  {sessionQueue.map((item, index) => (
                    <div
                      key={item.id}
                      className="mt-2 flex flex-wrap items-center gap-2 border-t pt-2"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="line-clamp-2 break-words">
                          {index + 1}. {item.text || '附件消息'}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {item.chatMode === 'agent' ? 'Agent' : '普通对话'} · 附件{' '}
                          {item.files.length}
                          {item.uncertain && ' · 发送结果待核实'}
                          {item.referenceRejected &&
                            ' · 文件引用或配置已变化，请取回草稿后重新选择'}
                          {item.files
                            .filter(
                              (file) =>
                                file.reference ||
                                file.artifactReference ||
                                file.skillReference ||
                                file.mcpReference
                            )
                            .map((file, index) => (
                              <span key={index} className="block break-all">
                                {file.reference
                                  ? file.reference.path +
                                    ' · 版本 ' +
                                    file.reference.sha256.slice(0, 12)
                                  : file.skillReference
                                    ? '技能 ' +
                                      file.skillReference.name +
                                      ' ' +
                                      file.skillReference.digest.slice(0, 12)
                                    : file.mcpReference
                                      ? 'MCP ' + file.preview.name
                                      : file.preview.name +
                                        ' · 产物版本 v' +
                                        file.artifactReference!.version}
                              </span>
                            ))}
                        </p>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => editQueued(item)}
                      >
                        编辑
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          changeQueue((items) => items.filter((entry) => entry.id !== item.id))
                        }
                      >
                        取消
                      </Button>
                      {!disabled && item.referenceRejected && !item.uncertain && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => reclaimReferenceDraft(item)}
                        >
                          取回草稿
                        </Button>
                      )}
                      {!disabled && !item.auto && !item.referenceRejected && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => sendQueued(item)}
                        >
                          手动发送
                        </Button>
                      )}
                    </div>
                  ))}
                </section>
              )}
              <Dialog
                open={!!editingQueue}
                onOpenChange={(open) => {
                  if (!open) closeQueueEditor()
                }}
              >
                <DialogContent>
                  <DialogTitle>编辑待发送消息</DialogTitle>
                  <DialogDescription>
                    保留原附件及发送配置。仅修改尚未领取的消息文本。
                  </DialogDescription>
                  <Textarea
                    aria-label="待发送消息文本"
                    className="min-h-24 rounded-lg border bg-background p-2"
                    maxLength={32000}
                    value={editingQueue?.text ?? ''}
                    onChange={(e) =>
                      setEditingQueue((old) => old && { ...old, text: e.target.value })
                    }
                  />
                  <div className="flex justify-end gap-2">
                    <Button variant="outline" onClick={() => closeQueueEditor()}>
                      取消
                    </Button>
                    <Button
                      disabled={
                        !editingQueue ||
                        !queueRef.current.some(
                          (item) =>
                            item.id === editingQueue.id &&
                            (!!editingQueue.text.trim() || !!item.files.length)
                        )
                      }
                      onClick={() => {
                        if (editingQueue)
                          changeQueue((items) =>
                            items.map((item) =>
                              item.id === editingQueue.id
                                ? { ...item, text: editingQueue.text.trim() }
                                : item
                            )
                          )
                        closeQueueEditor()
                      }}
                    >
                      保存编辑
                    </Button>
                  </div>
                </DialogContent>
              </Dialog>
              <form
                id="composer"
                className={
                  'aw-content aw-composer relative ' +
                  (dropActive ? 'border-primary ring-2 ring-primary/20' : '')
                }
                onDragOver={(event) => {
                  if (!inputDisabled && event.dataTransfer.types.includes('Files')) {
                    event.preventDefault()
                    setDropActive(true)
                  }
                }}
                onDragLeave={(event) => {
                  if (
                    !(event.relatedTarget instanceof Node) ||
                    !event.currentTarget.contains(event.relatedTarget)
                  )
                    setDropActive(false)
                }}
                onDrop={(event) => {
                  if (event.dataTransfer.types.includes('Files')) {
                    event.preventDefault()
                    setDropActive(false)
                    void attachFiles(Array.from(event.dataTransfer.files))
                  }
                }}
                onPaste={(event) => {
                  if (event.clipboardData?.files.length) {
                    event.preventDefault()
                    void attachFiles(Array.from(event.clipboardData.files))
                  }
                }}
                onSubmit={(e) => {
                  e.preventDefault()
                  submit()
                }}
              >
                {shortcuts.popup}
                {dropActive && (
                  <p className="my-1 text-center text-xs text-primary">释放文件添加附件</p>
                )}
                <DraftAttachments
                  files={attachments}
                  onRemove={(i) => {
                    if (!attachmentBusy)
                      setAttachments((old) => old.filter((_, index) => index !== i))
                  }}
                />
                <label className="sr-only" htmlFor="prompt">
                  输入消息
                </label>
                <textarea
                  id="prompt"
                  ref={promptRef}
                  rows={1}
                  maxLength={32000}
                  disabled={inputDisabled}
                  placeholder={queueable ? '输入补充指令，加入待发送队列' : composerHint}
                  className="aw-message-text block min-h-12 max-h-46 w-full resize-none bg-transparent px-2 py-2 outline-none focus-visible:outline-none"
                  value={prompt}
                  aria-autocomplete="list"
                  aria-controls={shortcuts.visible ? 'composer-shortcut-options' : undefined}
                  aria-activedescendant={shortcuts.activeId}
                  onCompositionStart={() => {
                    pendingCaret.current = undefined
                    composerInteraction.current++
                    shortcuts.cancelSelection()
                    setComposing(true)
                  }}
                  onCompositionEnd={(e) => {
                    setComposing(false)
                    setCaret(e.currentTarget.selectionStart ?? e.currentTarget.value.length)
                    setHasSelection(e.currentTarget.selectionStart !== e.currentTarget.selectionEnd)
                  }}
                  onSelect={(e) => {
                    const next = e.currentTarget.selectionStart ?? e.currentTarget.value.length
                    const selected = next !== e.currentTarget.selectionEnd
                    if (next !== caret || selected !== hasSelection) {
                      pendingCaret.current = undefined
                      composerInteraction.current++
                      shortcuts.cancelSelection()
                      setCaret(next)
                      setHasSelection(selected)
                    }
                  }}
                  onChange={(e) => {
                    pendingCaret.current = undefined
                    composerInteraction.current++
                    shortcuts.cancelSelection()
                    draftRef.current = { ...draftRef.current, text: e.target.value }
                    setPrompt(e.target.value)
                    setCaret(e.target.selectionStart ?? e.target.value.length)
                    setHasSelection(e.target.selectionStart !== e.target.selectionEnd)
                  }}
                  onKeyDown={(e) => {
                    if (shortcuts.handleKey(e)) return
                    if (
                      e.key === 'Enter' &&
                      !e.shiftKey &&
                      !composing &&
                      !e.nativeEvent.isComposing &&
                      e.keyCode !== 229
                    ) {
                      e.preventDefault()
                      submit()
                    }
                  }}
                />
                {attachmentBusy && (
                  <p
                    role="status"
                    className="flex items-center gap-1 px-2 text-xs text-muted-foreground"
                  >
                    <LoaderCircle className="size-4 animate-spin" />
                    读取附件…
                  </p>
                )}
                <div className="mt-auto flex items-center justify-between gap-2 px-1 pt-1">
                  <div className="aw-composer-toolbar flex min-w-0 flex-wrap items-center gap-1">
                    <AttachmentPicker
                      disabled={inputDisabled || attachmentBusy}
                      supportsImages={current?.model?.supportsImages === true}
                      onFiles={(files) => void attachFiles(files)}
                      onExtension={(kind) => setExtension({ kind, seq: Date.now() })}
                      onWorkspace={workspaceAvailable ? openWorkspace : undefined}
                    />
                    <label
                      className="flex min-w-0 items-center gap-0.5 text-xs text-muted-foreground"
                      title={
                        listing?.search?.provider === 'native' && current?.model?.nativeSearch
                          ? '自动/开启：模型原生搜索及安全网页读取；显式权限仍有效'
                          : '当前未启用或未识别模型原生搜索能力；仍可安全读取公开网页'
                      }
                    >
                      <SelectField
                        leading={<Globe className="size-4 shrink-0" />}
                        disabled={disabled}
                        aria-label="联网搜索模式"
                        aria-description={'当前：' + searchModeLabels[selectedSearchMode]}
                        title={searchModeLabels[selectedSearchMode]}
                        className="aw-composer-tool aw-composer-select"
                        compact
                        value={selectedSearchMode}
                        onValueChange={(nextValue) => setSearchMode(nextValue as SearchMode)}
                      >
                        <SelectOption value="auto">{searchModeLabels.auto}</SelectOption>
                        <SelectOption value="on">{searchModeLabels.on}</SelectOption>
                        <SelectOption value="off">{searchModeLabels.off}</SelectOption>
                      </SelectField>
                    </label>
                    {current?.model?.reasoning && (
                      <label className="flex min-w-0 items-center gap-0.5 text-xs text-muted-foreground">
                        <SelectField
                          leading={
                            <>
                              <BrainCircuit aria-hidden="true" className="size-4 shrink-0" />
                              <span className="hidden text-muted-foreground md:inline">
                                深度思考
                              </span>
                            </>
                          }
                          aria-label="深度思考"
                          aria-description={'当前：' + reasoningLabel}
                          title={'深度思考 · ' + reasoningLabel}
                          className="aw-composer-tool aw-composer-select"
                          compact
                          disabled={disabled}
                          value={reasoning ?? ''}
                          onValueChange={(nextValue) =>
                            setReasoning((nextValue || undefined) as ReasoningEffort | undefined)
                          }
                        >
                          <SelectOption value="">默认</SelectOption>
                          {current.model.reasoning.levels.map((level) => (
                            <SelectOption key={level} value={level}>
                              {reasoningLabels[level] ?? level}
                            </SelectOption>
                          ))}
                        </SelectField>
                      </label>
                    )}
                    <label className="flex min-w-0 items-center text-xs text-muted-foreground">
                      <SelectField
                        aria-label="对话模式"
                        aria-description={
                          chatMode === 'agent' ? '当前：Agent 模式' : '当前：普通对话'
                        }
                        title={chatMode === 'agent' ? 'Agent 模式' : '普通对话'}
                        className="aw-composer-tool aw-composer-mode"
                        compact
                        disabled={disabled}
                        value={chatMode}
                        onValueChange={(nextValue) => setChatMode(nextValue as ChatMode)}
                      >
                        <SelectOption value="agent">
                          <span className="inline-flex items-center gap-2">
                            <Sparkles aria-hidden="true" className="size-4 shrink-0" />
                            Agent 模式
                          </span>
                        </SelectOption>
                        <SelectOption value="chat">
                          <span className="inline-flex items-center gap-2">
                            <MessageCircle aria-hidden="true" className="size-4 shrink-0" />
                            普通对话
                          </span>
                        </SelectOption>
                      </SelectField>
                    </label>
                    {empty && listing?.profiles?.length ? (
                      <div className="flex items-center gap-2">
                        <Popover>
                          <PopoverTrigger asChild>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              aria-label="新会话配置"
                              aria-description={newModelSummary}
                              title={'新会话配置 · ' + newModelSummary}
                              className="aw-action aw-composer-tool text-xs font-normal"
                            >
                              <Cpu aria-hidden="true" className="size-4 shrink-0" />
                              <span className="hidden md:inline">{newModelSummary}</span>
                              <ChevronDown size={12} className="hidden md:block" />
                            </Button>
                          </PopoverTrigger>

                          <PopoverContent
                            side="top"
                            sideOffset={8}
                            align="end"
                            className="w-72 max-w-[calc(100vw-2rem)] p-3"
                          >
                            {listing.presets && listing.presets.length > 0 && (
                              <label className="block mb-2 text-xs text-muted-foreground">
                                Agent 预设
                                <SelectField
                                  aria-label="新会话 Agent 预设"

                                  value={chosenPreset}
                                  disabled={creating || busy}
                                  onValueChange={(nextValue) => {
                                    const option = listing.presets?.find((p) => p.id === nextValue)
                                    if (!option) return
                                    if (
                                      option.profile &&
                                      !listing.profiles?.some(
                                        (p) => p.id === option.profile && p.available
                                      )
                                    ) {
                                      fail(Error('此预设首选模型不可用，请先在设置中指定有效模型'))
                                      return
                                    }
                                    const previousPreset = presetChoice.current,
                                      previousProfile = profileChoice.current
                                    const rollback = () => {
                                      presetChoice.current = previousPreset
                                      setChosenPreset(previousPreset ?? 'general')
                                      profileChoice.current = previousProfile
                                      setChosenProfile(previousProfile)
                                    }
                                    presetChoice.current = option.id
                                    setChosenPreset(option.id)
                                    if (option.profile) {
                                      profileChoice.current = option.profile
                                      setChosenProfile(option.profile)
                                    }
                                    void newChat()
                                      .then((created) => {
                                        if (!created) {
                                          rollback()
                                          return
                                        }
                                        setPrompt(prompt)
                                        setAttachments(attachments)
                                      })
                                      .catch((error) => {
                                        rollback()
                                        fail(error)
                                      })
                                  }}
                                >
                                  {listing.presets.map((p) => (
                                    <SelectOption key={p.id} value={p.id}>
                                      {p.name}
                                    </SelectOption>
                                  ))}
                                </SelectField>
                              </label>
                            )}
                            <ModelPicker
                              profiles={listing.profiles}
                              value={chosenProfile}
                              disabled={busy || creating}
                              onChange={(id) => {
                                profileChoice.current = id
                                setChosenProfile(id)
                                void newChat()
                                  .then(() => {
                                    setPrompt(prompt)
                                    setAttachments(attachments)
                                  })
                                  .catch(fail)
                              }}
                            />
                            {listing.workspaces && listing.workspaces.length > 1 && (
                              <SelectField
                                aria-label="新会话工作区"

                                disabled={creating || busy}
                                value={chosenWorkspace}
                                onValueChange={(nextValue) => {
                                  workspaceChoice.current = nextValue
                                  setChosenWorkspace(nextValue)
                                  void newChat()
                                    .then(() => {
                                      setPrompt(prompt)
                                      setAttachments(attachments)
                                    })
                                    .catch(fail)
                                }}
                              >
                                {listing.workspaces.map((w) => (
                                  <SelectOption key={w.id} value={w.id}>
                                    {w.label} ·{' '}
                                    {w.mode === 'off'
                                      ? '聊天'
                                      : w.mode === 'read-only'
                                        ? '只读'
                                        : '编辑'}
                                  </SelectOption>
                                ))}
                              </SelectField>
                            )}
                          </PopoverContent>
                        </Popover>
                      </div>
                    ) : null}
                  </div>
                  <div className="aw-composer-actions flex shrink-0 items-center gap-1">
                    <ContextRing
                      usage={usage}
                      onOpen={() => setPanel((v) => (v === 'context' ? null : 'context'))}
                    />
                    <Button
                      id="send"
                      size="icon"
                      type={submitting ? 'submit' : 'button'}
                      className="size-[34px] rounded-full disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100"
                      variant={primaryAction === 'abandon' ? 'outline' : 'default'}
                      aria-label={primaryLabel}
                      title={
                        primaryAction === 'queue' ? '发送补充消息（进入待发送队列）' : primaryLabel
                      }
                      disabled={
                        submitting
                          ? (primaryAction === 'send' ? disabled : inputDisabled) ||
                            controlBusy ||
                            approvalBusy ||
                            attachmentBusy ||
                            !hasDraft
                          : controlBusy || (primaryAction !== 'stop' && approvalBusy)
                      }
                      onClick={
                        primaryAction === 'stop'
                          ? () => void control('stop')
                          : primaryAction === 'abandon'
                            ? () => void control('abandon')
                            : primaryAction === 'resume'
                              ? () => void drive('resume')
                              : undefined
                      }
                    >
                      {primaryAction === 'stop' ? (
                        <Square size={16} fill="currentColor" />
                      ) : primaryAction === 'abandon' ? (
                        <X size={18} />
                      ) : primaryAction === 'resume' ? (
                        <Play size={16} />
                      ) : (
                        <ArrowUp size={18} />
                      )}
                    </Button>
                  </div>
                </div>
              </form>
              <div
                className={
                  'aw-content mt-2 flex flex-wrap' +
                  (!showRunControls && (!displayNotice || displayNotice === '运行状态已同步')
                    ? ' sr-only'
                    : '') +
                  ' items-center justify-between gap-x-2 text-[11px] leading-5 text-muted-foreground'
                }
              >
                <p id="notice" role="status" className="min-w-0 flex-1">
                  {displayNotice}
                </p>
                {showRunControls ? (
                  <div
                    className="ml-auto flex shrink-0 items-center gap-1"
                    role="group"
                    aria-label="运行控制"
                  >
                    {showStop && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="min-h-11 px-2 text-xs text-foreground md:min-h-8"
                        disabled={controlBusy}
                        onClick={() => void control('stop')}
                      >
                        <Square className="size-3.5" aria-hidden="true" />
                        停止生成
                      </Button>
                    )}
                    {showResume && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="min-h-11 px-2 text-xs text-foreground md:min-h-8"
                        disabled={controlBusy || approvalBusy}
                        onClick={() => void drive('resume')}
                      >
                        <Play className="size-3.5" aria-hidden="true" />
                        {resumeLabel === '继续生成' ? resumeLabel : '恢复运行'}
                      </Button>
                    )}
                    {showAbandon && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="min-h-11 px-2 text-xs text-foreground md:min-h-8"
                        disabled={controlBusy || approvalBusy}
                        onClick={() => void control('abandon')}
                      >
                        <X className="size-3.5" aria-hidden="true" />
                        放弃
                      </Button>
                    )}
                  </div>
                ) : (
                  <span className="hidden sm:inline">
                    {primaryAction === 'send'
                      ? 'Enter 发送 · Shift+Enter 换行'
                      : statusName(busy ? 'running' : (current?.state.status ?? 'running'))}
                  </span>
                )}
              </div>
            </div>
          </section>
          {detailContent &&
            (mobileDetails ? (
              <Dialog
                open={true}
                onOpenChange={(open) => {
                  if (!open) setPanel(null)
                }}
              >
                <DialogContent
                  className="fixed inset-y-0 top-0 right-0 left-auto flex h-dvh w-full max-w-[min(100vw,520px)] translate-x-0 translate-y-0 flex-col gap-0 rounded-none p-0"
                  showCloseButton={false}
                >
                  <DialogTitle className="sr-only">运行详情</DialogTitle>
                  <DialogDescription className="sr-only">
                    查看当前会话真实执行信息
                  </DialogDescription>
                  {detailContent}
                </DialogContent>
              </Dialog>
            ) : (
              <aside
                aria-label="运行面板"
                className="aw-panel relative flex min-w-0 shrink-0 flex-col"
                style={{ width: panelWidth }}
              >
                {detailContent}
              </aside>
            ))}
        </div>
      </main>
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
