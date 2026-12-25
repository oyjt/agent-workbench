import { createRoot } from 'react-dom/client'
import { useEffect, useLayoutEffect, useRef, useState, useCallback } from 'react'
import { DefaultChatTransport, readUIMessageStream, type UIMessage } from 'ai/ui'
import {
  PanelLeft,
  ArrowDown,
  ArrowUp,
  Activity,
  ListChecks,
  BrainCircuit,
  Square,
  ShieldAlert,
} from 'lucide-react'
import { useStickToBottom } from 'use-stick-to-bottom'
import { QuestionCard } from './components/chat/question-card.tsx'
import {
  AttachmentPicker,
  DraftAttachments,
  type DraftAttachment,
} from './components/chat/attachments.tsx'
import type { AttachmentPayload, AttachmentView } from '@agent-workbench/protocol/attachments'
import { SessionSidebar } from './components/chat/session-sidebar.tsx'
import { Message, liveEntries } from './components/chat/message.tsx'
import { Button } from './components/ui/button.tsx'
import { RunInspector } from './components/chat/run-inspector.tsx'
import { SettingsDialog } from './components/settings-dialog.tsx'
import { ThemeManager } from './components/theme-manager.tsx'
import { UsagePanel } from './components/usage-panel.tsx'
import { Task, TaskTrigger, TaskContent, TaskItem } from './components/ai-elements/task.tsx'
import { CodeOutput } from './components/code-output.tsx'
import type { RunSummary, JobSummary } from '@agent-workbench/protocol/run'
import { api, path, statusName, type Session, type Listing, type Usage } from './lib/api.ts'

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
function App() {
  const [listing, setListing] = useState<Listing | null>(null),
    [current, setCurrent] = useState<Session | null>(null),
    [busy, setBusy] = useState(false),
    [live, setLive] = useState<UIMessage | null>(null),
    [userText, setUserText] = useState(''),
    [prompt, setPrompt] = useState(''),
    [notice, setNotice] = useState('重要工具操作需要确认；请核实 Agent 的输出。'),
    [sidebar, setSidebar] = useState(false),
    [usagePanel, setUsagePanel] = useState(false),
    [runPanel, setRunPanel] = useState(false),
    [usage, setUsage] = useState<Usage | undefined>(undefined),
    [approvalBusy, setApprovalBusy] = useState(false),
    [chosenProfile, setChosenProfile] = useState(''),
    [chosenWorkspace, setChosenWorkspace] = useState(''),
    [query, setQuery] = useState(''),
    [archived, setArchived] = useState(false),
    [attachments, setAttachments] = useState<DraftAttachment[]>([]),
    [sentAttachments, setSentAttachments] = useState<AttachmentView[]>([]),
    [historyWindow, setHistoryWindow] = useState({ id: '', start: 0 })
  const filters = useRef({ query: '', archived: false }),
    listGeneration = useRef(0),
    selectionGeneration = useRef(0)
  const drafts = useRef(new Map<string, { text: string; files: DraftAttachment[] }>()),
    draftRef = useRef({ text: '', files: [] as DraftAttachment[] })
  useEffect(() => {
    draftRef.current = { text: prompt, files: attachments }
  }, [prompt, attachments])
  const profileChoice = useRef<string>(''),
    workspaceChoice = useRef<string>(''),
    busyRef = useRef(false),
    currentRef = useRef<Session | null>(null),
    promptRef = useRef<HTMLTextAreaElement>(null)
  const { scrollRef, contentRef, isAtBottom, scrollToBottom } = useStickToBottom({
    initial: 'instant',
    resize: 'instant',
  })
  const historyAnchor = useRef<number | undefined>(undefined)
  const historyStart =
    historyWindow.id === current?.id
      ? historyWindow.start
      : Math.max(0, (current?.history.length ?? 0) - 80)
  useLayoutEffect(() => {
    if (current && historyWindow.id !== current.id)
      setHistoryWindow({ id: current.id, start: Math.max(0, current.history.length - 80) })
    else if (historyAnchor.current !== undefined && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight - historyAnchor.current
      historyAnchor.current = undefined
    }
  }, [current?.id, historyWindow])
  const update = useCallback((value: Session) => {
    currentRef.current = value
    setCurrent(value)
    setUsage(value.usage)
    localStorage.setItem('aw-session', value.id)
  }, [])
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
    return result
  }, [])
  const fail = (error: unknown) =>
    setNotice(error instanceof Error ? error.message : '操作失败，请检查本地服务')
  const select = useCallback(
    async (id: string) => {
      if (busyRef.current) return
      const generation = ++selectionGeneration.current
      const old = currentRef.current?.id
      if (old && old !== id) {
        drafts.current.delete(old)
        drafts.current.set(old, draftRef.current)
        if (drafts.current.size > 32) drafts.current.delete(drafts.current.keys().next().value!)
      }
      const session = await api<Session>(path(id))
      if (generation !== selectionGeneration.current) return
      update(session)
      setLive(null)
      setUserText('')
      setSentAttachments([])
      setSidebar(false)
      if (old !== id) {
        const saved = drafts.current.get(id)
        setPrompt(saved?.text ?? '')
        setAttachments(saved?.files ?? [])
      }
      await list()
    },
    [list, update]
  )
  const resetFilter = () => {
    filters.current = { query: '', archived: false }
    setQuery('')
    setArchived(false)
  }
  const newChat = useCallback(async () => {
    if (busyRef.current) return
    resetFilter()
    const result = await api<Session>('/api/sessions', {
      profile: profileChoice.current || undefined,
      workspace: workspaceChoice.current || undefined,
    })
    await select(result.id)
    return result
  }, [select])
  const reload = useCallback(
    async (id = currentRef.current?.id, settleStream = false) => {
      if (!id) return
      const value = await api<Session>(path(id))
      if (currentRef.current?.id === id || !currentRef.current) {
        // 权威历史与临时流式消息在同一个 React 更新批次交接，不能等待异步列表刷新后才清除。
        if (settleStream) {
          setLive(null)
          setUserText('')
          setSentAttachments([])
        }
        update(value)
      }
      await list()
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
            setNotice('本地工作台已连接')
            return
          } catch {
            localStorage.removeItem('aw-session')
          }
        }
        if (result.sessions.length) await select(result.sessions[0].id)
        else if (result.defaultProfile) await newChat()
        else {
          setNotice('请先在右上角设置中配置模型')
          return
        }
        setNotice('本地工作台已连接')
      } catch {
        if (!closed) setNotice('连接失败，请检查本地服务配置')
      }
    })()
    return () => {
      closed = true
    }
  }, [list, select, newChat])
  useEffect(() => {
    void scrollToBottom({ animation: 'instant' })
  }, [current?.id, scrollToBottom])
  useEffect(() => {
    if (!current) return
    const id = current.id
    const timer = setInterval(() => {
      if (busyRef.current) {
        void api<RunSummary[]>(path(id) + '/runs')
          .then((runs) => {
            if (currentRef.current?.id === id && busyRef.current) {
              const next = { ...currentRef.current, runs, plan: runs[0]?.plan ?? [] }
              currentRef.current = next
              setCurrent(next)
            }
          })
          .catch(() => {})
        if (usagePanel)
          void api<Usage>(path(id) + '/usage')
            .then((v) => {
              if (currentRef.current?.id === id) setUsage(v)
            })
            .catch(() => {})
      } else if (currentRef.current?.state.status === 'running') void reload(id).catch(() => {})
      if (currentRef.current?.jobs?.some((j) => j.status === 'running'))
        void api<JobSummary[]>(path(id) + '/jobs')
          .then((jobs) => {
            if (currentRef.current?.id === id) {
              const next = { ...currentRef.current, jobs }
              currentRef.current = next
              setCurrent(next)
            }
          })
          .catch(() => {})
    }, 1800)
    return () => clearInterval(timer)
  }, [current?.id, reload, usagePanel])
  async function drive(
    mode: 'send' | 'resume',
    text = '',
    sessionOverride?: Session,
    files: DraftAttachment[] = []
  ) {
    if (busyRef.current) return
    let session = sessionOverride ?? currentRef.current
    if (!session) {
      session = (await newChat()) ?? currentRef.current
    }
    if (!session) return
    const id = session.id
    busyRef.current = true
    setBusy(true)
    setLive(null)
    setUserText(mode === 'send' ? text || '请分析用户提供的附件。' : '')
    setSentAttachments(files.map((f) => f.preview))
    setNotice('正在运行…')
    const transport = new DefaultChatTransport({
      api: path(id) + '/chat',
      prepareSendMessagesRequest: () => ({
        body:
          mode === 'send'
            ? { action: mode, text, attachments: files.map((f) => f.payload) }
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
      for await (const message of readUIMessageStream({
        stream,
        message: mode === 'resume' ? seedApproval(session) : undefined,
        onError: () => setNotice('运行中断，正在同步权威会话状态'),
      }))
        setLive(structuredClone(message))
      setNotice('运行状态已同步')
    } catch {
      if (mode === 'send') {
        setPrompt(text)
        setAttachments(files)
      }
      setNotice('传输中断或会话状态已变更，正在同步；请核实后再发送')
    } finally {
      try {
        await reload(id, true)
      } catch {
        setNotice('无法读取会话，刷新后重试')
      }
      busyRef.current = false
      setBusy(false)
    }
  }
  async function approve(id: string, allow: boolean, answer?: string) {
    const session = currentRef.current
    if (!session || approvalBusy || busyRef.current) return
    setApprovalBusy(true)
    try {
      const next = await api<Session>(path(session.id) + '/approval', { id, allow, answer })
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
    if (!s) return
    try {
      if (action === 'abandon' && !confirm('放弃未完成请求？已完成的外部工具操作不会撤销。')) return
      const next = await api<Session>(path(s.id) + '/' + action, {})
      if (!busyRef.current) update(next)
    } catch (error) {
      fail(error)
    }
  }
  async function cancelJob(id: string) {
    const session = currentRef.current
    if (!session || !confirm('停止该后台命令？已发生的副作用不会撤销。')) return
    try {
      await api<Session>(path(session.id) + '/jobs/' + id + '/cancel', {})
      await reload(session.id)
    } catch (error) {
      fail(error)
    }
  }
  async function forkSession(id: string, before?: number, regenerate = false) {
    if (busyRef.current) return
    try {
      const result = await api<{
        session: Session
        draft?: string
        draftAttachments?: AttachmentPayload[]
        draftPreviews?: AttachmentView[]
      }>(path(id) + '/fork', before === undefined ? {} : { before })
      resetFilter()
      await select(result.session.id)
      setPrompt(result.draft ?? '')
      const files = (result.draftAttachments ?? []).map((payload, index) => ({
        payload,
        preview: result.draftPreviews?.[index] ?? {
          name: payload.name,
          mediaType: 'text/plain',
          size: Math.floor((payload.data.length * 3) / 4),
        },
      }))
      setAttachments(files)
      if (result.draft) promptRef.current?.focus()
      setNotice('已创建独立分支；历史工具不会被自动重放')
      if (regenerate && (result.draft || files.length)) {
        setPrompt('')
        setAttachments([])
        await drive('send', result.draft ?? '', result.session, files)
      }
    } catch (error) {
      fail(error)
    }
  }
  async function importSession(file: File) {
    try {
      if (file.size > 110 * 1024) throw Error('导入文件超过 110 KiB')
      const transcript: unknown = JSON.parse(await file.text())
      const imported = await api<Session>('/api/sessions/import', {
        profile: profileChoice.current || undefined,
        workspace: workspaceChoice.current || undefined,
        transcript,
      })
      resetFilter()
      await select(imported.id)
      setNotice('已导入纯文本会话，不恢复历史工具或审批')
    } catch (error) {
      fail(error)
    }
  }
  async function sessionAction(
    session: Listing['sessions'][number],
    action: 'rename' | 'pin' | 'archive' | 'fork' | 'delete' | 'export' | 'export-md',
    title?: string
  ) {
    try {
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
      const result = await api<Session>(path(session.id) + '/metadata', patch)
      if (currentRef.current?.id === session.id) update(result)
      await list()
    } catch (error) {
      fail(error)
    }
  }
  const disabled =
    busy || !current || current.archived || current.readOnly || current.state.status !== 'idle'
  const submit = () => {
    const text = prompt.trim()
    if ((!text && !attachments.length) || disabled) return
    const files = attachments
    setPrompt('')
    setAttachments([])
    void scrollToBottom()
    void drive('send', text, undefined, files).catch(fail)
  }
  return (
    <div className="flex h-dvh overflow-hidden bg-background text-foreground">
      <SessionSidebar
        listing={listing}
        current={current}
        busy={busy}
        open={sidebar}
        profile={chosenProfile}
        workspace={chosenWorkspace}
        query={query}
        archived={archived}
        onClose={() => setSidebar(false)}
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
        onImport={importSession}
        onAction={sessionAction}
      />
      <main className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-16 shrink-0 items-center justify-between gap-3 border-b bg-card px-3 md:px-6">
          <div className="flex min-w-0 items-center gap-2">
            <Button
              id="open-sidebar"
              size="icon-sm"
              variant="ghost"
              aria-label="打开侧栏"
              className="md:hidden"
              onClick={() => setSidebar(true)}
            >
              <PanelLeft size={17} />
            </Button>
            <div className="min-w-0">
              <h1 id="title" className="truncate text-sm font-semibold">
                Agent Workbench
              </h1>
              <p id="model" className="truncate text-xs text-muted-foreground">
                {current?.model
                  ? current.model.provider + ' / ' + current.model.model
                  : listing
                    ? listing.model.provider + ' / ' + listing.model.id
                    : '连接本地模型…'}
                {listing?.harness?.preset ? ' · ' + listing.harness.preset : ''}
                {current?.workspaceInfo
                  ? ' · ' + current.workspaceInfo.label + ' / ' + current.workspaceInfo.mode
                  : ''}
              </p>
              {current?.workspaceInfo?.root && (
                <p
                  className="truncate text-[11px] text-muted-foreground"
                  title={current.workspaceInfo.root}
                >
                  {current.workspaceInfo.root}
                </p>
              )}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <span
              id="connection"
              className="hidden rounded-full bg-muted px-2 py-1 text-[11px] text-success sm:inline-flex"
            >
              <span className="mr-1">●</span>
              {busy ? '运行中' : '本地'}
            </span>
            <Button
              aria-label="运行详情"
              title="运行详情"
              size="sm"
              variant={runPanel ? 'secondary' : 'ghost'}
              onClick={() => {
                setUsagePanel(false)
                setRunPanel((v) => !v)
              }}
            >
              <ListChecks size={16} />
              <span className="hidden sm:inline">运行</span>
            </Button>
            <ThemeManager extensionThemes={listing?.harness?.themes} />
            <SettingsDialog
              disabled={busy}
              onSaved={async () => {
                const updated = await list()
                if (currentRef.current) await reload(currentRef.current.id)
                else if (updated.defaultProfile) await newChat()
              }}
            />
            <Button
              aria-label="Token 用量"
              title="Token 用量"
              size="sm"
              variant={usagePanel ? 'secondary' : 'ghost'}
              onClick={() => {
                setRunPanel(false)
                setUsagePanel((v) => !v)
              }}
            >
              <Activity size={16} />
              <span className="hidden sm:inline">用量</span>
            </Button>
          </div>
        </header>
        <div className="relative flex min-h-0 flex-1">
          <section id="chat-view" className="flex min-w-0 flex-1 flex-col">
            <div
              id="conversation"
              ref={scrollRef}
              role="log"
              aria-live="polite"
              className="min-h-0 flex-1 overflow-y-auto px-4 py-6"
            >
              <div ref={contentRef}>
                {!current?.history.length && !busy && !userText ? (
                  <div id="welcome" className="mx-auto mt-[12vh] max-w-xl text-center">
                    <div className="mx-auto mb-5 grid size-14 place-items-center rounded-2xl bg-primary text-primary-foreground">
                      <BrainCircuit size={29} />
                    </div>
                    <div className="text-[11px] font-semibold tracking-widest text-primary">
                      YOUR LOCAL AGENT
                    </div>
                    <h2 className="mt-2 text-3xl font-semibold tracking-tight md:text-4xl">
                      今天想完成什么？
                    </h2>
                    <p className="mt-3 text-sm leading-6 text-muted-foreground">
                      与多模型 Agent 对话，按需调用工具，按实际进展跟踪任务计划。
                    </p>
                    <div className="mt-7 grid gap-3 sm:grid-cols-2">
                      {[
                        [
                          '分析项目',
                          '理解现有代码、模块与约束',
                          '分析当前项目架构，列出关键模块与潜在风险',
                        ],
                        [
                          '审查变更',
                          '读取真实 Diff，提出改进建议',
                          '审查当前工作区的 Git 变更并给出建议，不修改文件',
                        ],
                      ].map(([title, description, text]) => (
                        <button
                          key={title}
                          className="rounded-2xl border bg-card p-4 text-left text-sm hover:border-primary"
                          onClick={() => {
                            setPrompt(text)
                            promptRef.current?.focus()
                          }}
                        >
                          <span className="block font-medium">{title}</span>
                          <span className="mt-1 block text-xs text-muted-foreground">
                            {description}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}
                {current?.runs?.[0]?.children?.length ? (
                  <div className="mx-auto mb-3 max-w-[800px] rounded-xl border bg-card p-3">
                    <h2 className="text-sm font-medium">子 Agent（只读）</h2>
                    {current.runs[0].children.map((child) => (
                      <button
                        key={child.session}
                        type="button"
                        disabled={busy}
                        onClick={() => void select(child.session)}
                        className="mt-1 block text-xs underline"
                      >
                        {child.session.slice(0, 8)} · {child.status}
                      </button>
                    ))}
                  </div>
                ) : null}
                {current?.jobs?.length ? (
                  <div className="mx-auto mb-3 max-w-[800px] rounded-xl border bg-card p-3">
                    <h2 className="text-sm font-medium">后台任务</h2>
                    {current.jobs.slice(0, 10).map((job) => (
                      <details key={job.id} className="mt-2 text-xs">
                        <summary>
                          {job.name} · {job.status}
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
                {current?.plan?.length ? (
                  <div
                    className="mx-auto mb-4 max-w-[800px] rounded-xl border bg-card p-3"
                    aria-label="当前执行计划"
                  >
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
                            <span className="mr-2 text-xs text-muted-foreground">{i.status}</span>
                            {i.title}
                          </TaskItem>
                        ))}
                      </TaskContent>
                    </Task>
                  </div>
                ) : null}
                <div id="messages" className="mx-auto max-w-[800px] space-y-5">
                  {historyStart > 0 && (
                    <Button
                      variant="ghost"
                      className="mx-auto flex"
                      onClick={() => {
                        const el = scrollRef.current
                        if (el) historyAnchor.current = el.scrollHeight - el.scrollTop
                        setHistoryWindow({ id: current!.id, start: Math.max(0, historyStart - 80) })
                      }}
                    >
                      加载更早消息
                    </Button>
                  )}
                  {current?.history.slice(historyStart).map((e, index) => (
                    <Message
                      entry={e}
                      key={historyStart + index}
                      onBranch={
                        !busy &&
                        !current.readOnly &&
                        current.state.status === 'idle' &&
                        e.role === 'user' &&
                        e.messageIndex !== undefined
                          ? () => void forkSession(current.id, e.messageIndex)
                          : undefined
                      }
                      onRetry={
                        !busy &&
                        !current.readOnly &&
                        current.state.status === 'idle' &&
                        e.role === 'assistant' &&
                        !current.history
                          .slice(historyStart + index + 1)
                          .some((x) => x.role === 'assistant' || x.role === 'user')
                          ? () => {
                              const previous = current.history
                                .slice(0, historyStart + index)
                                .findLast((x) => x.role === 'user')
                              if (previous?.messageIndex !== undefined)
                                void forkSession(current.id, previous.messageIndex, true)
                            }
                          : undefined
                      }
                    />
                  ))}
                  {userText && (
                    <Message
                      entry={{ role: 'user', text: userText, attachments: sentAttachments }}
                      streaming
                    />
                  )}
                  {live &&
                    liveEntries(live).map((e, i) => (
                      <Message entry={e} key={'live-' + i} streaming />
                    ))}
                  {busy && !live && (
                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      <span className="size-2 animate-pulse rounded-full bg-primary" />
                      正在接收模型响应
                    </div>
                  )}
                </div>
              </div>
            </div>
            {!isAtBottom && (
              <div className="relative h-0">
                <Button
                  variant="outline"
                  size="icon"
                  className="absolute bottom-3 left-1/2 z-10 -translate-x-1/2 rounded-full bg-card shadow-sm"
                  aria-label="滚动到底部"
                  onClick={() => void scrollToBottom()}
                >
                  <ArrowDown size={17} />
                </Button>
              </div>
            )}
            <div className="shrink-0 px-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
              <div id="approval" className="mx-auto mb-2 max-w-[800px] space-y-2">
                {!busy &&
                  current?.state.approvals?.map((a) =>
                    a.tool === 'ask_user' ? (
                      <QuestionCard
                        key={a.id}
                        approval={a}
                        busy={approvalBusy}
                        onReply={(allow, answer) => void approve(a.id, allow, answer)}
                      />
                    ) : (
                      <div className="rounded-xl border border-warning/60 bg-card p-3" key={a.id}>
                        <p className="mb-2 flex items-center gap-2 text-sm font-medium text-warning">
                          <ShieldAlert size={16} />
                          工具审批：{a.tool}
                        </p>
                        <CodeOutput value={a.input} />
                        {a.decision === undefined ? (
                          <div className="mt-2 flex gap-2">
                            <Button
                              size="sm"
                              disabled={approvalBusy}
                              onClick={() => void approve(a.id, true)}
                            >
                              批准
                            </Button>
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={approvalBusy}
                              onClick={() => void approve(a.id, false)}
                            >
                              拒绝
                            </Button>
                          </div>
                        ) : (
                          <p className="mt-2 text-xs">决定已记录，等待继续</p>
                        )}
                      </div>
                    )
                  )}
                {current?.archived && (
                  <div className="rounded-xl border bg-card p-2 text-xs text-muted-foreground">
                    会话已归档，请在历史会话中取消归档后继续。
                  </div>
                )}
                {current?.readOnly && (
                  <div className="rounded-xl border bg-card p-2 text-xs text-muted-foreground">
                    历史会话的运行配置已变化，仅查看；请新建会话继续。
                  </div>
                )}
                {(busy || (current && !current.readOnly && current.state.status !== 'idle')) && (
                  <div className="flex items-center gap-2 rounded-xl border bg-card p-2 text-xs">
                    <span className="mr-auto text-muted-foreground">
                      {busy ? '执行中' : statusName(current!.state.status)}
                    </span>
                    {busy || current?.state.status === 'running' ? (
                      <Button size="sm" variant="outline" onClick={() => void control('stop')}>
                        <Square size={13} />
                        停止
                      </Button>
                    ) : (
                      <>
                        {(current?.state.status === 'paused' ||
                          (current?.state.status === 'awaiting' &&
                            !current.state.approvals?.some((a) => a.decision === undefined))) && (
                          <Button size="sm" onClick={() => void drive('resume')}>
                            恢复
                          </Button>
                        )}
                        <Button size="sm" variant="outline" onClick={() => void control('abandon')}>
                          放弃
                        </Button>
                      </>
                    )}
                  </div>
                )}
              </div>
              <form
                id="composer"
                className="mx-auto max-w-[800px] rounded-3xl border bg-card p-3 shadow-sm focus-within:border-ring"
                onSubmit={(e) => {
                  e.preventDefault()
                  submit()
                }}
              >
                <DraftAttachments
                  files={attachments}
                  onRemove={(i) => setAttachments((old) => old.filter((_, index) => index !== i))}
                />
                <label className="sr-only" htmlFor="prompt">
                  输入消息
                </label>
                <textarea
                  id="prompt"
                  ref={promptRef}
                  rows={2}
                  maxLength={32000}
                  disabled={disabled}
                  placeholder="给 Agent Workbench 发送消息"
                  className="block max-h-36 w-full resize-none bg-transparent px-2 py-1 text-sm outline-none focus-visible:outline-none"
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      submit()
                    }
                  }}
                />
                <div className="flex items-center justify-between px-1">
                  <div className="flex items-center gap-1">
                    <AttachmentPicker
                      files={attachments}
                      disabled={disabled}
                      supportsImages={current?.model?.supportsImages === true}
                      onChange={(files) => {
                        if (currentRef.current?.id === current?.id) setAttachments(files)
                        else if (current?.id) {
                          drafts.current.set(current.id, {
                            text: drafts.current.get(current.id)?.text ?? '',
                            files,
                          })
                          setNotice('附件已保留在原会话草稿')
                        }
                      }}
                      onError={setNotice}
                    />
                    <span className="hidden text-xs text-muted-foreground sm:inline">
                      Enter 发送 · Shift+Enter 换行
                    </span>
                  </div>
                  <Button
                    id="send"
                    size="icon"
                    type="submit"
                    className="rounded-full"
                    aria-label="发送消息"
                    disabled={disabled || (!prompt.trim() && !attachments.length)}
                  >
                    <ArrowUp size={19} />
                  </Button>
                </div>
              </form>
              <p
                id="notice"
                role="status"
                className="mx-auto mt-2 min-h-5 max-w-[800px] text-center text-xs text-muted-foreground"
              >
                {notice}
              </p>
            </div>
          </section>
          {usagePanel && (
            <aside
              aria-label="用量面板"
              className="absolute inset-y-0 right-0 z-20 w-[min(100vw,340px)] border-l bg-card shadow-md lg:static lg:w-80 lg:shrink-0 lg:shadow-none"
            >
              <div className="absolute right-2 top-2">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="关闭用量"
                  onClick={() => setUsagePanel(false)}
                >
                  ×
                </Button>
              </div>
              <UsagePanel
                usage={usage}
                disabled={disabled}
                onCompact={async () => {
                  if (!currentRef.current) return
                  try {
                    const result = await api<Session & { change: unknown }>(
                      path(currentRef.current.id) + '/compact',
                      {}
                    )
                    update(result)
                    setNotice(
                      result.change ? '上下文压缩成功，原始历史保留' : '暂无可安全压缩的历史'
                    )
                  } catch (e) {
                    fail(e)
                  }
                }}
              />
            </aside>
          )}
          {runPanel && current && (
            <aside
              aria-label="运行面板"
              className="absolute inset-y-0 right-0 z-20 w-[min(100vw,360px)] border-l bg-card shadow-md lg:static lg:w-88 lg:shrink-0 lg:shadow-none"
            >
              <div className="absolute right-2 top-2">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="关闭运行详情"
                  onClick={() => setRunPanel(false)}
                >
                  ×
                </Button>
              </div>
              <RunInspector session={current} onChild={(id) => void select(id).catch(fail)} />
            </aside>
          )}
        </div>
      </main>
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
