import { Input } from '../ui/input.tsx'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { SearchRange } from '@agent-workbench/protocol/api'
import { Search } from 'lucide-react'
import { api, type Listing } from '../../lib/api.ts'
import { Button } from '../ui/button.tsx'
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '../ui/dialog.tsx'
/** 文本节点与 mark 均由 React 渲染；不将摘要解释成 HTML。 */
function Highlighted({ text, ranges = [] }: { text: string; ranges?: SearchRange[] }) {
  const parts: ReactNode[] = []
  let cursor = 0
  for (const { start, end } of ranges) {
    if (start < cursor || end <= start || end > text.length) continue
    parts.push(
      text.slice(cursor, start),
      <mark
        key={start}
        className="rounded-[2px] bg-primary/15 px-0.5 font-semibold text-foreground"
      >
        {text.slice(start, end)}
      </mark>
    )
    cursor = end
  }
  parts.push(text.slice(cursor))
  return <>{parts}</>
}
export function SessionSearch({
  open,
  onOpen,
  onSelect,
  busy,
  onRestore,
  initialArchived = false,
}: {
  initialArchived?: boolean
  open: boolean
  onOpen: (v: boolean) => void
  onSelect: (id: string, locator?: string) => void
  busy: boolean
  onRestore: (s: Listing['sessions'][number]) => Promise<void>
}) {
  const [query, setQuery] = useState(''),
    [archived, setArchived] = useState(false),
    [results, setResults] = useState<Listing['sessions']>([]),
    [index, setIndex] = useState(0),
    [loading, setLoading] = useState(false),
    [error, setError] = useState('')
  const resultsRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (open) {
      setArchived(initialArchived)
      setQuery('')
    }
  }, [open, initialArchived])
  useEffect(() => {
    if (!open) return
    const abort = new AbortController()
    setLoading(true)
    setResults([])
    setIndex(0)
    setError('')
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ q: query })
      if (archived) params.set('archived', '1')
      void api<Listing>('/api/sessions?' + params, undefined, abort.signal)
        .then((v) => {
          if (!abort.signal.aborted) setResults(v.sessions)
        })
        .catch((e) => {
          if (!abort.signal.aborted) setError(e instanceof Error ? e.message : '搜索失败')
        })
        .finally(() => {
          if (!abort.signal.aborted) setLoading(false)
        })
    }, 180)
    return () => {
      abort.abort()
      clearTimeout(timer)
    }
  }, [open, query, archived])
  useEffect(() => {
    resultsRef.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: 'nearest' })
  }, [index])
  const select = (row: Listing['sessions'][number]) => {
    if (loading || busy) return
    onOpen(false)
    onSelect(row.id, row.searchMatch?.message?.locator)
  }
  return (
    <Dialog open={open} onOpenChange={onOpen}>
      <DialogContent
        className="sm:max-w-[680px]"
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            setIndex((v) =>
              results.length
                ? (v + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length
                : 0
            )
          } else if (
            e.key === 'Enter' &&
            e.target instanceof HTMLInputElement &&
            !busy &&
            results[index]
          ) {
            e.preventDefault()
            select(results[index])
          }
        }}
      >
        <DialogTitle>搜索会话</DialogTitle>
        <DialogDescription>搜索标题及正文，或查看已归档会话。</DialogDescription>
        <div className="flex items-center gap-2">
          <Search size={17} />
          <Input
            autoFocus
            aria-label="搜索会话"
            placeholder="搜索会话标题或正文…"

            value={query}
            maxLength={100}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <div className="flex gap-2">
          <Button variant={archived ? 'ghost' : 'outline'} onClick={() => setArchived(false)}>
            全部会话
          </Button>
          <Button variant={archived ? 'outline' : 'ghost'} onClick={() => setArchived(true)}>
            已归档
          </Button>
        </div>
        <div
          ref={resultsRef}
          className="max-h-80 overflow-y-auto"
          role="listbox"
          aria-label="搜索结果"
        >
          {loading ? (
            <p className="text-sm text-muted-foreground">搜索中…</p>
          ) : error ? (
            <p role="alert">{error}</p>
          ) : !results.length ? (
            <p className="p-4 text-center text-sm text-muted-foreground">没有匹配的会话</p>
          ) : (
            results.map((s, i) => (
              <div
                key={s.id}
                className={'flex items-center rounded-md ' + (index === i ? 'bg-accent' : '')}
              >
                <button
                  role="option"
                  aria-label={s.title}
                  aria-selected={index === i}
                  disabled={busy}
                  className="min-w-0 flex-1 truncate p-3 text-left text-sm"
                  onClick={() => select(s)}
                >
                  <span className="block truncate">
                    <Highlighted text={s.title} ranges={s.searchMatch?.titleRanges} />
                  </span>
                  {s.searchMatch?.message && (
                    <span className="block whitespace-normal break-words text-xs text-muted-foreground">
                      <span className="font-medium">
                        {s.searchMatch.message.role === 'user' ? '你：' : '助手：'}
                      </span>
                      {s.searchMatch.message.leading && '…'}
                      <Highlighted
                        text={s.searchMatch.message.text}
                        ranges={s.searchMatch.message.ranges}
                      />
                      {s.searchMatch.message.trailing && '…'}
                    </span>
                  )}
                </button>
                {archived && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => {
                      void onRestore(s)
                        .then(() => setResults((v) => v.filter((x) => x.id !== s.id)))
                        .catch((e) => setError(String(e)))
                    }}
                  >
                    恢复
                  </Button>
                )}
              </div>
            ))
          )}
        </div>
        <p className="text-xs text-muted-foreground">↑ ↓ 选择 · Enter 打开 · Esc 关闭</p>
      </DialogContent>
    </Dialog>
  )
}
