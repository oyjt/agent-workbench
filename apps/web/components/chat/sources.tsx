import { useEffect, useRef } from 'react'
import { Globe } from 'lucide-react'
import type { WebSource } from '@agent-workbench/protocol/search'

/** 点击引用只定位来源面板；用户再次点击实际 URL 才打开外站。 */
export function CitationMarker({
  index,
  title,
  onSelect,
}: {
  index: number
  title: string
  onSelect: (index: number) => void
}) {
  return (
    <button
      type="button"
      className="mx-0.5 inline-flex rounded bg-muted px-1.5 align-baseline text-xs font-medium text-primary hover:bg-accent"
      aria-label={`查看来源 ${index + 1}：${title}`}
      title={title}
      onClick={() => onSelect(index)}
    >
      [{index + 1}]
    </button>
  )
}

export function SourcePanel({ sources, selected }: { sources: WebSource[]; selected?: number }) {
  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (selected === undefined) return
    const element = panel.current?.querySelector<HTMLElement>(`[data-source-index="${selected}"]`)
    element?.focus({ preventScroll: true })
    element?.scrollIntoView({ block: 'nearest' })
  }, [selected])
  return (
    <div
      ref={panel}
      role="region"
      aria-label="来源面板"
      className="mt-3 space-y-1.5 rounded-lg border bg-card p-3 text-xs text-muted-foreground"
    >
      <div className="flex items-center gap-2 font-medium text-foreground">
        <Globe size={14} /> 来源 · {sources.length} 个
      </div>
      {sources.map((source, index) => (
        <div
          key={source.url}
          className={'rounded-md p-1.5 ' + (selected === index ? 'bg-accent' : '')}
        >
          <a
            data-source-index={index}
            className="flex items-start gap-2 font-medium text-foreground hover:text-primary"
            href={source.url}
            target="_blank"
            rel="noopener noreferrer"
            title={source.url}
          >
            <span className="shrink-0 text-primary">[{index + 1}]</span>
            <span className="min-w-0 break-words">{source.title || source.url}</span>
          </a>
          {selected === index && (
            <div className="mt-1 ml-5 space-y-1 break-all">
              <p>{source.url}</p>
              {source.snippet && <p className="break-words">{source.snippet}</p>}
            </div>
          )}
        </div>
      ))}
    </div>
  )
}
