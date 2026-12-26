import { lazy, memo, Suspense, useEffect, useRef, useState } from 'react'
import {
  BrainCircuit,
  Check,
  Copy,
  FileCode2,
  GitBranch,
  RefreshCw,
  FileText,
  UserRound,
  ChevronRight,
  Download,
  Globe,
  ChevronLeft,
  LoaderCircle,
  ShieldAlert,
  CircleX,
  CheckCircle2,
} from 'lucide-react'
import { type UIMessage, isToolUIPart, getToolName } from 'ai/ui'
import { webSourceSchema } from '@agent-workbench/protocol/search'
import type { Entry } from '../../lib/api.ts'
import { Button } from '../ui/button.tsx'
import { CodeOutput } from '../code-output.tsx'
import { withLiveSources } from '../../lib/search-sources.ts'
const MarkdownMessage = lazy(() =>
  import('./markdown-message.tsx').then((module) => ({ default: module.MarkdownMessage }))
)

const toolStatus: Record<string, string> = {
  'input-streaming': '准备中',
  'input-available': '执行中',
  'approval-requested': '等待审批',
  'approval-responded': '审批已记录',
  'output-available': '已完成',
  'output-error': '失败',
  'output-denied': '已拒绝',
}
export function liveEntries(message: UIMessage): Entry[] {
  const entries = message.parts.flatMap((part): Entry[] => {
    if (part.type === 'text') {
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
      text: '工具 ' + getToolName(part) + ' · ' + (toolStatus[part.state] ?? part.state),
      input: part.input,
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

function ReasoningCard({ entry }: { entry: Entry }) {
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
      className="group my-1 ml-10 rounded-lg border bg-tool px-3 py-2.5 text-xs text-muted-foreground"
      data-role="reasoning"
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 font-medium text-foreground">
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
function toolOutput(value: unknown) {
  if (
    value &&
    typeof value === 'object' &&
    'type' in value &&
    ['text', 'json', 'error-text', 'error-json'].includes(String(value.type)) &&
    'value' in value
  )
    return value.value
  return value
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
    case 'input-streaming':
    case 'input-available':
      return <LoaderCircle className="size-4 shrink-0 animate-spin text-primary" />
    default:
      return <FileCode2 className="size-4 shrink-0 text-muted-foreground" />
  }
}
export const Message = memo(function Message({
  entry,
  streaming = false,
  onBranch,
  onRetry,
  versions,
}: {
  entry: Entry
  streaming?: boolean
  onBranch?: () => void
  onRetry?: () => void
  versions?: { index: number; count: number; onSelect: (index: number) => void }
}) {
  const [copied, setCopied] = useState(false)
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
  if (entry.role === 'reasoning') return <ReasoningCard entry={entry} />
  if (entry.role === 'sources')
    return (
      <div className="ml-10 my-1 text-xs text-muted-foreground">
        <span>来源</span>
        {links}
      </div>
    )
  if (entry.role === 'tool' || entry.role === 'context')
    return (
      <details className="group my-1 ml-10 rounded-lg border bg-tool px-3 py-2.5 text-xs text-muted-foreground">
        <summary className="flex cursor-pointer list-none items-center gap-2 font-medium text-foreground">
          <ToolState state={entry.toolState} />
          <ChevronRight className="ml-auto order-last size-3.5 shrink-0 text-muted-foreground group-open:rotate-90" />
          <span className="min-w-0 break-words">
            {entry.role === 'context'
              ? entry.text.startsWith('[Workbench 续写]')
                ? '已请求继续生成'
                : '运行上下文增量'
              : entry.text}
          </span>
        </summary>
        <div className="mt-2 space-y-2">
          {entry.role === 'context' ? (
            <CodeOutput value={entry.text} />
          ) : (
            <>
              {entry.input !== undefined && <CodeOutput title="输入" value={entry.input} />}
              {entry.output !== undefined && (
                <CodeOutput title="输出" value={toolOutput(entry.output)} />
              )}
              {links}
            </>
          )}
        </div>
      </details>
    )
  const user = entry.role === 'user'
  return (
    <article
      className="group flex min-w-0 items-start gap-2.5 rounded-xl py-1"
      data-role={entry.role}
    >
      <span
        aria-hidden="true"
        className={
          'mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg ' +
          (user ? 'bg-muted text-muted-foreground' : 'bg-primary text-primary-foreground')
        }
      >
        {user ? <UserRound size={17} /> : <BrainCircuit size={17} />}
      </span>
      <div className="min-w-0 flex-1">
        <div className="mb-1 flex items-center gap-2 text-xs font-semibold text-muted-foreground">
          {user ? '你' : '助手'}
          {streaming && !user ? (
            <span className="size-1.5 animate-pulse rounded-full bg-primary" />
          ) : null}
        </div>
        <div
          className={
            user ? 'w-fit max-w-full rounded-xl bg-message px-3.5 py-2.5' : 'min-w-0 py-0.5'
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
                        {file.name} · {Math.ceil(file.size / 1024)} KB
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
        {!streaming && (
          <div className="mt-1 flex gap-0.5 text-muted-foreground">
            <Button
              variant="ghost"
              size="icon-xs"
              className="aw-action"
              title="复制消息"
              aria-label="复制消息"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(entry.text)
                  setCopied(true)
                  setTimeout(() => setCopied(false), 1800)
                } catch {
                  setCopied(false)
                }
              }}
            >
              {copied ? <Check size={14} /> : <Copy size={14} />}
            </Button>
            {!user && entry.text && (
              <Button
                variant="ghost"
                size="icon-xs"
                className="aw-action"
                title="下载回复 Markdown"
                aria-label="下载回复 Markdown"
                onClick={() => {
                  const url = URL.createObjectURL(
                    new Blob([entry.text], { type: 'text/markdown;charset=utf-8' })
                  )
                  const link = document.createElement('a')
                  link.href = url
                  link.download = 'agent-response.md'
                  link.click()
                  setTimeout(() => URL.revokeObjectURL(url), 1000)
                }}
              >
                <Download size={14} />
              </Button>
            )}
            {versions && (
              <div className="flex items-center gap-0.5" aria-label="回答版本">
                <Button
                  variant="ghost"
                  size="icon-xs"
                  className="aw-action"
                  aria-label="上一版本"
                  disabled={versions.index === 0}
                  onClick={() => versions.onSelect(versions.index - 1)}
                >
                  <ChevronLeft size={14} />
                </Button>
                <span className="text-xs tabular-nums">
                  {versions.index + 1}/{versions.count}
                </span>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  className="aw-action"
                  aria-label="下一版本"
                  disabled={versions.index === versions.count - 1}
                  onClick={() => versions.onSelect(versions.index + 1)}
                >
                  <ChevronRight size={14} />
                </Button>
              </div>
            )}
            {onRetry && (
              <Button
                variant="ghost"
                size="icon-xs"
                className="aw-action"
                title="在新分支重新生成"
                aria-label="在新分支重新生成"
                onClick={onRetry}
              >
                <RefreshCw size={14} />
              </Button>
            )}
            {onBranch && (
              <Button
                variant="ghost"
                size="icon-xs"
                className="aw-action"
                title="编辑并创建分支"
                aria-label="编辑并创建分支"
                onClick={onBranch}
              >
                <GitBranch size={14} />
              </Button>
            )}
          </div>
        )}
      </div>
    </article>
  )
})
