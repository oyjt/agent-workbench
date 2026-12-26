import { useEffect, useState } from 'react'
import type { HistoryPage } from '@agent-workbench/protocol/api'
import { Search } from 'lucide-react'
import { api, path, type Listing } from '../../lib/api.ts'
import { Button } from '../ui/button.tsx'
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '../ui/dialog.tsx'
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
  onSelect: (id: string, query?: string) => void
  busy: boolean
  onRestore: (s: Listing['sessions'][number]) => Promise<void>
}) {
  const [query, setQuery] = useState(''),
    [archived, setArchived] = useState(false),
    [results, setResults] = useState<Listing['sessions']>([]),
    [index, setIndex] = useState(0),
    [loading, setLoading] = useState(false),
    [error, setError] = useState(''),
    [snippets, setSnippets] = useState<Record<string, string>>({})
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
    setSnippets({})
    setIndex(0)
    setError('')
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ q: query })
      if (archived) params.set('archived', '1')
      void api<Listing>('/api/sessions?' + params, undefined, abort.signal)
        .then((v) => {
          if (!abort.signal.aborted) {
            setResults(v.sessions)
            if (query.trim())
              for (const row of v.sessions.slice(0, 12))
                void api<HistoryPage>(
                  path(row.id) + '/history?q=' + encodeURIComponent(query),
                  undefined,
                  abort.signal
                )
                  .then((detail) => {
                    if (abort.signal.aborted) return
                    const text = detail.entries.find(
                      (entry) =>
                        (entry.role === 'user' || entry.role === 'assistant') &&
                        entry.text.toLowerCase().includes(query.toLowerCase())
                    )?.text
                    if (text) {
                      const at = text.toLowerCase().indexOf(query.toLowerCase())
                      setSnippets((old) => ({
                        ...old,
                        [row.id]: text.slice(Math.max(0, at - 40), at + query.length + 80),
                      }))
                    }
                  })
                  .catch(() => {})
          }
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
  const select = (id: string) => {
    onOpen(false)
    onSelect(id, query)
  }
  return (
    <Dialog open={open} onOpenChange={onOpen}>
      <DialogContent
        className="sm:max-w-[680px]"
        onKeyDown={(e) => {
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
            select(results[index].id)
          }
        }}
      >
        <DialogTitle>搜索会话</DialogTitle>
        <DialogDescription>搜索标题及正文，或查看已归档会话。</DialogDescription>
        <div className="flex items-center gap-2">
          <Search size={17} />
          <input
            autoFocus
            aria-label="搜索会话"
            placeholder="搜索会话标题或正文…"
            className="aw-field"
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
        <div className="max-h-80 overflow-y-auto" role="listbox" aria-label="搜索结果">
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
                  onClick={() => select(s.id)}
                >
                  <span className="block truncate">{s.title}</span>
                  {snippets[s.id] && (
                    <span className="block truncate text-xs text-muted-foreground">
                      {snippets[s.id]}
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
