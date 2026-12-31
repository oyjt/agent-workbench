import { lazy, memo, Suspense, useEffect, useRef, useState } from 'react'
import {
  BrainCircuit,
  SquareCheck,
  Check,
  Copy,
  FileCode2,
  GitBranch,
  RefreshCw,
  FileText,
  ChevronRight,
  Download,
  Ellipsis,
  Globe,
  ChevronLeft,
  LoaderCircle,
  ShieldAlert,
  CircleX,
  CheckCircle2,
  Clock3,
} from 'lucide-react'
import { type UIMessage, isToolUIPart, getToolName } from 'ai/ui'
import { webSourceSchema } from '@agent-workbench/protocol/search'
import type { ArtifactMeta } from '@agent-workbench/protocol/artifacts'
import { api, path, type Entry } from '../../lib/api.ts'
import { Button } from '../ui/button.tsx'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from '../ui/dropdown-menu.tsx'
import { CodeOutput } from '../code-output.tsx'
import { withLiveSources } from '../../lib/search-sources.ts'
import { toolInput, toolLabel, toolOutput, toolStatus } from '../../lib/tool-presentation.ts'
const MarkdownMessage = lazy(() =>
  import('./markdown-message.tsx').then((module) => ({ default: module.MarkdownMessage }))
)

export function liveEntries(message: UIMessage): Entry[] {
  const entries = message.parts.flatMap((part): Entry[] => {
    if (part.type === 'text') {
      if (!part.text.trim()) return []
      const citations = (part.citations ?? []).flatMap(({ source }) => {
        if (source.sourceType !== 'url') return []
        const parsed = webSourceSchema.safeParse({
          url: source.url,
          title: (source.title || source.url).slice(0, 500),
        })
        return parsed.success ? [parsed.data] : []
      })
      return [
        {
          role: 'assistant',
          text: part.text,
          sources: citations,
          citationUrls: citations.map((source) => source.url),
        },
      ]
    }
    if (part.type === 'reasoning')
      return part.text
        ? [{ role: 'reasoning', text: part.text, reasoningState: part.state ?? 'streaming' }]
        : []
    if (part.type === 'source-url') {
      const source = webSourceSchema.safeParse({
        url: part.url,
        title: (part.title || part.url).slice(0, 500),
      })
      return source.success ? [{ role: 'sources', text: '来源', sources: [source.data] }] : []
    }
    if (!isToolUIPart(part)) return []
    const entry: Entry = {
      role: 'tool',
      text: '工具 ' + getToolName(part) + ' · ' + toolStatus(part.state),
      toolName: getToolName(part),
      input:
        part.state === 'input-streaming' ||
        ['replace_text', 'create_file'].includes(getToolName(part))
          ? undefined
          : part.input,
      toolState: part.state,
      callId: part.toolCallId,
    }
    if (part.state === 'output-available') {
      entry.output = part.output
      if (['web_search', 'web_fetch'].includes(getToolName(part))) {
        const value = part.output as {
          sources?: unknown[]
          url?: unknown
          title?: unknown
        } | null
        entry.sources = (
          Array.isArray(value?.sources)
            ? value.sources
            : value?.url
              ? [{ url: value.url, title: value.title }]
              : []
        ).flatMap((raw) => {
          const parsed = webSourceSchema.safeParse(raw)
          return parsed.success ? [parsed.data] : []
        })
      }
    }
    if (part.state === 'output-error') entry.output = part.errorText
    if (part.state === 'output-denied') entry.output = '拒绝了该工具的执行'
    return [entry]
  })
  return withLiveSources(entries)
}

function ReasoningCard({ entry, historyId }: { entry: Entry; historyId?: string }) {
  const thinking = entry.reasoningState === 'streaming'
  const started = useRef(Date.now())
  const [duration, setDuration] = useState<number | undefined>(entry.durationMs)
  const [open, setOpen] = useState(thinking)
  const wasThinking = useRef(thinking)
  useEffect(() => {
    if (!thinking) {
      if (wasThinking.current) {
        setDuration(Date.now() - started.current)
        setOpen(false)
      }
      wasThinking.current = false
      return
    }
    const timer = setInterval(() => setDuration(Date.now() - started.current), 250)
    return () => clearInterval(timer)
  }, [thinking])
  const measured = entry.durationMs ?? duration
  return (
    <details
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className="aw-trace group rounded-lg bg-tool px-3 py-1.5 text-ui-caption text-muted-foreground"
      id={historyId}
      data-role="reasoning"
    >
      <summary className="flex min-h-7 cursor-pointer list-none items-center gap-2 font-medium text-foreground">
        {thinking ? (
          <LoaderCircle className="size-4 animate-spin text-primary" />
        ) : (
          <BrainCircuit className="size-4 text-muted-foreground" />
        )}
        <span>
          {thinking ? '正在思考' : '思考过程'}
          {measured !== undefined ? ' · ' + (measured / 1000).toFixed(1) + ' 秒' : ''}
        </span>
        <ChevronRight className="ml-auto size-3.5 shrink-0 group-open:rotate-90" />
      </summary>
      <p className="mt-2 max-h-72 overflow-y-auto whitespace-pre-wrap break-words border-l pl-3 leading-relaxed">
        {entry.text}
      </p>
    </details>
  )
}
function ToolState({ state }: { state?: string }) {
  switch (state) {
    case 'output-available':
      return <CheckCircle2 className="size-4 shrink-0 text-success" />
    case 'output-error':
    case 'output-denied':
      return <CircleX className="size-4 shrink-0 text-error" />
    case 'interrupted':
    case 'approval-requested':
    case 'approval-responded':
      return <ShieldAlert className="size-4 shrink-0 text-warning" />
    case 'input-available':
      return <Clock3 className="size-4 shrink-0 text-muted-foreground" />
    case 'input-streaming':
      return <LoaderCircle className="size-4 shrink-0 animate-spin text-primary" />
    default:
      return <FileCode2 className="size-4 shrink-0 text-muted-foreground" />
  }
}
export const Message = memo(function Message({
  entry,
  streaming = false,
  historyId,
  searchTarget = false,
  sessionId,
  onBranch,
  onRetry,
  versions,
  webArtifact,
  onPreviewArtifact,
}: {
  entry: Entry
  streaming?: boolean
  historyId?: string
  searchTarget?: boolean
  sessionId?: string
  onBranch?: () => void
  onRetry?: () => void
  webArtifact?: ArtifactMeta
  onPreviewArtifact?: (artifact: ArtifactMeta) => void
  versions?: { index: number; count: number; onSelect: (index: number) => void }
}) {
  const [copyStatus, setCopyStatus] = useState<'copied' | 'failed'>()
  const copied = copyStatus === 'copied'
  useEffect(() => {
    if (!copyStatus) return
    const timeout = setTimeout(
      () => setCopyStatus(undefined),
      copyStatus === 'failed' ? 4500 : 1800
    )
    return () => clearTimeout(timeout)
  }, [copyStatus])
  const [expanded, setExpanded] = useState(false)
  const [loaded, setLoaded] = useState<{ ref: string; output: unknown }>()
  const [outputError, setOutputError] = useState('')
  const [retryOutput, setRetryOutput] = useState(0)
  const outputRef = entry.outputRef
  useEffect(() => {
    if (!expanded || !outputRef || !sessionId || loaded?.ref === outputRef) return
    const abort = new AbortController()
    setOutputError('')
    void api<{ output: unknown }>(
      path(sessionId) + '/history-output?ref=' + encodeURIComponent(outputRef),
      undefined,
      abort.signal
    )
      .then((result) => {
        if (!abort.signal.aborted) setLoaded({ ref: outputRef, output: result.output })
      })
      .catch((error) => {
        if (!abort.signal.aborted) setOutputError(error.message)
      })
    return () => abort.abort()
  }, [expanded, outputRef, sessionId, loaded?.ref, retryOutput])
  const output = outputRef ? (loaded?.ref === outputRef ? loaded.output : undefined) : entry.output
  const links = !!entry.sources?.length && (
    <div className="mt-2 flex flex-wrap gap-2">
      {entry.sources.map((source, index) => (
        <a
          key={source.url}
          href={source.url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex max-w-full items-center gap-1.5 rounded-lg border bg-card px-2 py-1.5 text-xs text-foreground hover:bg-muted"
          title={source.url}
        >
          <Globe className="size-3.5 shrink-0" />
          <span className="truncate">
            {index + 1}. {source.title}
          </span>
        </a>
      ))}
    </div>
  )
  if (entry.role === 'reasoning') return <ReasoningCard entry={entry} historyId={historyId} />
  if (entry.role === 'sources')
    return (
      <div id={historyId} className="aw-trace text-xs text-muted-foreground">
        <span>来源</span>
        {links}
      </div>
    )
  if (entry.role === 'tool' || entry.role === 'context') {
    const name = entry.toolName
    const target = name ? toolInput(name, entry.input) : undefined
    const reason = entry.toolState === 'output-error' ? toolOutput(output) : undefined
    return (
      <>
        <details
          className="aw-trace group rounded-lg bg-tool px-3 py-1.5 text-ui-caption text-muted-foreground"
          id={historyId}
          onToggle={(event) => setExpanded(event.currentTarget.open)}
          data-tool-call={entry.callId}
          data-tool-state={entry.toolState}
        >
          <summary className="flex min-h-7 cursor-pointer list-none items-start gap-2 text-foreground">
            <ToolState state={entry.toolState} />
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 flex-wrap items-baseline gap-1.5 leading-5">
                <span className="font-medium">
                  {entry.role === 'context'
                    ? entry.text.startsWith('[Workbench 续写]')
                      ? '系统续接上下文'
                      : '运行上下文增量'
                    : name
                      ? toolLabel(name)
                      : entry.text}
                </span>
                {entry.toolState && (
                  <span
                    className={
                      entry.toolState === 'output-error' || entry.toolState === 'output-denied'
                        ? 'text-error'
                        : ['interrupted', 'approval-requested'].includes(entry.toolState)
                          ? 'text-warning'
                          : 'text-muted-foreground'
                    }
                  >
                    {toolStatus(entry.toolState)}
                  </span>
                )}
              </div>
              {target && (
                <p className="truncate text-muted-foreground" title={target}>
                  {target}
                </p>
              )}
              {typeof reason === 'string' && (
                <p className="mt-0.5 line-clamp-2 break-words text-error">{reason}</p>
              )}
            </div>
            <ChevronRight className="mt-0.5 size-3.5 shrink-0 text-muted-foreground group-open:rotate-90" />
          </summary>
          {expanded && (
            <div className="mt-2 space-y-2">
              {entry.role === 'context' ? (
                <CodeOutput value={entry.text} />
              ) : (
                <>
                  {name && <p className="text-xs text-muted-foreground">{name}</p>}
                  {entry.input !== undefined && <CodeOutput title="输入" value={entry.input} />}
                  {output !== undefined ? (
                    <CodeOutput title="输出" value={toolOutput(output)} />
                  ) : (
                    outputRef &&
                    (outputError ? (
                      <div role="alert">
                        {outputError}
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setRetryOutput((n) => n + 1)}
                        >
                          重试
                        </Button>
                      </div>
                    ) : (
                      <p role="status">
                        正在读取工具结果（{Math.ceil((entry.outputBytes ?? 0) / 1024)} KiB）…
                      </p>
                    ))
                  )}
                  {links}
                </>
              )}
            </div>
          )}
        </details>
        {webArtifact && onPreviewArtifact && (
          <Button
            variant="outline"
            className="aw-trace h-auto max-w-full justify-start gap-3 py-3 text-left"
            aria-label={'预览网页产物：' + webArtifact.name}
            onClick={() => onPreviewArtifact(webArtifact)}
          >
            <FileCode2 className="size-5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm">{webArtifact.name}</span>
              <span className="block text-xs font-normal text-muted-foreground">
                打开安全预览 · v{webArtifact.version}
              </span>
            </span>
            <ChevronRight className="size-4 shrink-0" />
          </Button>
        )}
      </>
    )
  }
  const user = entry.role === 'user'
  const copyMessage = async () => {
    try {
      await navigator.clipboard.writeText(entry.text)
      setCopyStatus('copied')
    } catch {
      setCopyStatus('failed')
    }
  }
  const downloadReply = () => {
    const url = URL.createObjectURL(new Blob([entry.text], { type: 'text/markdown;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = 'agent-response.md'
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return (
    <article
      id={historyId}
      className={
        'aw-message group flex min-w-0 items-start gap-2.5 rounded-xl py-1 ' +
        (user ? 'justify-end' : '') +
        (searchTarget ? ' ring-2 ring-primary/40 ring-offset-2 ring-offset-background' : '')
      }
      data-role={entry.role}
      data-search-target={searchTarget || undefined}
      aria-label={searchTarget ? '搜索命中消息' : undefined}
    >
      {user && !streaming && (entry.text || onBranch) && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              className="aw-action mt-1 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 [@media(hover:none)]:opacity-100"
              title="用户消息操作"
              aria-label="用户消息操作"
            >
              {copied ? <Check className="size-4" /> : <Ellipsis className="size-4" />}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {entry.text && (
              <DropdownMenuItem onSelect={() => void copyMessage()}>
                <Copy className="size-4" />
                复制消息
              </DropdownMenuItem>
            )}
            {onBranch && (
              <DropdownMenuItem onSelect={onBranch}>
                <GitBranch className="size-4" />
                编辑并创建分支
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      <div className={user ? 'min-w-0 max-w-[83%]' : 'min-w-0 flex-1'}>
        <div
          className={
            user
              ? 'sr-only'
              : 'mb-2 flex items-center gap-2 text-xs font-semibold text-muted-foreground'
          }
        >
          {!user && <SquareCheck size={17} strokeWidth={1.75} />}
          {user ? '你' : '助手'}
          {streaming && !user ? (
            <span className="size-1.5 animate-pulse rounded-full bg-primary" />
          ) : null}
        </div>
        <div
          className={
            user
              ? 'w-fit max-w-full rounded-[17px] rounded-br-[5px] bg-message px-4 py-3'
              : 'min-w-0 py-0.5'
          }
        >
          {user ? (
            <>
              <p className="aw-message-text whitespace-pre-wrap">{entry.text}</p>
              {!!entry.attachments?.length && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {entry.attachments.map((file, index) => (
                    <details
                      key={index}
                      className="max-w-full rounded-lg border bg-card p-2 text-xs"
                    >
                      <summary className="cursor-pointer">
                        <FileText size={14} className="mr-1 inline" />
                        {file.workspaceReference?.path ?? file.name} · {Math.ceil(file.size / 1024)}{' '}
                        KB
                        {file.workspaceReference
                          ? ' · 工作区引用快照 · 版本 ' +
                            file.workspaceReference.sha256.slice(0, 12)
                          : ''}
                        {file.skillReference
                          ? ' · 技能引用快照 · ' + file.skillReference.digest.slice(0, 12)
                          : null}
                        {file.mcpReference ? ' · MCP ' + file.mcpReference.kind + ' 引用快照' : ''}
                        {file.artifactReference
                          ? ' · 产物引用快照 · 版本 v' + file.artifactReference.version
                          : ''}
                        {file.extracted ? ' · 已提取文字' : ''}
                      </summary>
                      {file.image && (
                        <img
                          alt={file.name}
                          src={file.image}
                          loading="lazy"
                          className="mt-2 max-h-60 max-w-full rounded-md object-contain"
                        />
                      )}
                      {file.textPreview && (
                        <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words">
                          {file.textPreview}
                        </pre>
                      )}
                    </details>
                  ))}
                </div>
              )}
            </>
          ) : (
            <Suspense
              fallback={<p className="aw-message-text whitespace-pre-wrap">{entry.text}</p>}
            >
              <MarkdownMessage
                text={entry.text}
                streaming={streaming}
                sources={entry.sources}
                citationUrls={entry.citationUrls}
                showSources={entry.showSources}
              />
            </Suspense>
          )}
        </div>
        {!user && !streaming && (entry.text || onRetry || onBranch || versions) && (
          <div
            role="group"
            aria-label="回复操作"
            className="mt-1 flex flex-wrap items-center gap-0.5 text-muted-foreground"
          >
            {entry.text && (
              <Button
                variant="ghost"
                size="icon-sm"
                className="aw-action"
                title="复制回复"
                aria-label="复制回复"
                onClick={() => void copyMessage()}
              >
                {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
              </Button>
            )}
            {entry.text && (
              <Button
                variant="ghost"
                size="icon-sm"
                className="aw-action"
                title="下载回复 Markdown"
                aria-label="下载回复 Markdown"
                onClick={downloadReply}
              >
                <Download className="size-4" />
              </Button>
            )}
            {(onRetry || onBranch) && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="aw-action data-[state=open]:bg-accent"
                    title="更多回复操作"
                    aria-label="更多回复操作"
                  >
                    <Ellipsis className="size-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="min-w-44">
                  {onRetry && (
                    <DropdownMenuItem onSelect={onRetry}>
                      <RefreshCw className="size-4" />
                      重试
                    </DropdownMenuItem>
                  )}
                  {onBranch && (
                    <DropdownMenuItem onSelect={onBranch}>
                      <GitBranch className="size-4" />
                      在新聊天中创建分支
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            {versions && (
              <div className="flex items-center gap-0.5" aria-label="回答版本">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="aw-action"
                  aria-label="上一版本"
                  disabled={versions.index === 0}
                  onClick={() => versions.onSelect(versions.index - 1)}
                >
                  <ChevronLeft className="size-4" />
                </Button>
                <span className="text-xs tabular-nums">
                  {versions.index + 1}/{versions.count}
                </span>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="aw-action"
                  aria-label="下一版本"
                  disabled={versions.index === versions.count - 1}
                  onClick={() => versions.onSelect(versions.index + 1)}
                >
                  <ChevronRight className="size-4" />
                </Button>
              </div>
            )}
          </div>
        )}
        <p
          aria-live="polite"
          aria-atomic="true"
          className={copyStatus === 'failed' ? 'mt-1 text-xs text-error' : 'sr-only'}
        >
          {copyStatus === 'copied'
            ? '已复制消息'
            : copyStatus === 'failed'
              ? '复制失败，请手动选中文本复制。'
              : ''}
        </p>
      </div>
    </article>
  )
})
