import { lazy, memo, Suspense, useState } from 'react'
import { BrainCircuit, Check, Copy, FileCode2, GitBranch, RefreshCw, FileText } from 'lucide-react'
import { type UIMessage, isToolUIPart, getToolName } from 'ai/ui'
import type { Entry } from '../../lib/api.ts'
import { Button } from '../ui/button.tsx'
import { CodeOutput } from '../code-output.tsx'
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
  return message.parts.flatMap((part) => {
    if (part.type === 'text') return [{ role: 'assistant', text: part.text }]
    if (!isToolUIPart(part)) return []
    const entry: Entry = {
      role: 'tool',
      text: '工具 ' + getToolName(part) + ' · ' + (toolStatus[part.state] ?? part.state),
      input: part.input,
      callId: part.toolCallId,
    }
    if (part.state === 'output-available') entry.output = part.output
    if (part.state === 'output-error') entry.output = part.errorText
    return [entry]
  })
}

export const Message = memo(function Message({
  entry,
  streaming = false,
  onBranch,
  onRetry,
}: {
  entry: Entry
  streaming?: boolean
  onBranch?: () => void
  onRetry?: () => void
}) {
  const [copied, setCopied] = useState(false)
  if (entry.role === 'tool' || entry.role === 'context')
    return (
      <details className="my-1 rounded-xl border bg-tool px-3 py-2 text-xs text-muted-foreground">
        <summary className="cursor-pointer font-medium text-foreground">
          <FileCode2 size={14} className="mr-1.5 inline" />
          {entry.role === 'context' ? '运行上下文增量' : entry.text}
        </summary>
        <div className="mt-2 space-y-2">
          {entry.role === 'context' ? (
            <CodeOutput value={entry.text} />
          ) : (
            <>
              {entry.input !== undefined && <CodeOutput title="输入" value={entry.input} />}
              {entry.output !== undefined && <CodeOutput title="输出" value={entry.output} />}
            </>
          )}
        </div>
      </details>
    )
  const user = entry.role === 'user'
  return (
    <article className={user ? 'flex justify-end' : 'flex min-w-0 items-start gap-3'}>
      {!user && (
        <span
          aria-hidden="true"
          className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-xl border bg-card text-primary"
        >
          <BrainCircuit size={17} />
        </span>
      )}
      <div className={user ? 'max-w-[85%] rounded-2xl bg-message px-4 py-3' : 'min-w-0 flex-1'}>
        {user ? (
          <>
            <p className="whitespace-pre-wrap break-words text-[15px] leading-7">{entry.text}</p>
            {!!entry.attachments?.length && (
              <div className="mt-2 flex flex-wrap gap-2">
                {entry.attachments.map((file, index) => (
                  <details key={index} className="max-w-full rounded-lg border bg-card p-2 text-xs">
                    <summary className="cursor-pointer">
                      <FileText size={14} className="mr-1 inline" />
                      {file.name} · {Math.ceil(file.size / 1024)} KB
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
            fallback={
              <p className="whitespace-pre-wrap break-words text-[15px] leading-7">{entry.text}</p>
            }
          >
            <MarkdownMessage text={entry.text} streaming={streaming} />
          </Suspense>
        )}
        {!streaming && (
          <div className="mt-1 flex gap-1">
            <Button
              variant="ghost"
              size="icon-sm"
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
            {onRetry && (
              <Button
                variant="ghost"
                size="icon-sm"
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
                size="icon-sm"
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
