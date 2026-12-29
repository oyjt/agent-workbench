import { Textarea } from './ui/textarea.tsx'
import { useEffect, useRef, useState } from 'react'
import type { MemoryItem, MemorySuggestion } from '@agent-workbench/protocol/api'
import { api, path } from '../lib/api.ts'
import { Button } from './ui/button.tsx'

/** 只在用户主动打开建议时查询；编辑结果未经明确确认不进入记忆。 */
export function MemorySuggestions({
  session,
  disabled,
  onSaved,
}: {
  session: string
  disabled: boolean
  onSaved: () => void
}) {
  const [items, setItems] = useState<(MemorySuggestion & { draft: string })[]>([])
  const [checked, setChecked] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const operation = useRef<AbortController>(undefined)
  useEffect(() => () => operation.current?.abort(), [])
  useEffect(() => {
    if (disabled) {
      operation.current?.abort()
      operation.current = undefined
      setItems([])
      setChecked(false)
      setLoading(false)
    }
  }, [disabled])
  async function find() {
    if (operation.current || disabled) return
    const controller = new AbortController()
    operation.current = controller
    setLoading(true)
    setError('')
    setChecked(false)
    setItems([])
    try {
      const found = await api<MemorySuggestion[]>(
        path(session) + '/memory/suggestions',
        undefined,
        controller.signal
      )
      if (!controller.signal.aborted) {
        setItems(found.map((item) => ({ ...item, draft: item.text })))
        setChecked(true)
      }
    } catch {
      if (!controller.signal.aborted) setError('无法读取记忆建议；请确认当前会话及配置可用。')
    } finally {
      if (operation.current === controller) {
        operation.current = undefined
        setLoading(false)
      }
    }
  }
  async function confirm(item: MemorySuggestion & { draft: string }) {
    if (operation.current || disabled || !item.draft.trim()) return
    const controller = new AbortController()
    operation.current = controller
    setLoading(true)
    setError('')
    try {
      await api<MemoryItem>(
        path(session) + '/memory/suggestions/confirm',
        {
          messageIndex: item.messageIndex,
          sourceHash: item.sourceHash,
          text: item.draft,
          confirmed: true,
        },
        controller.signal
      )
      if (!controller.signal.aborted) {
        setItems((old) => old.filter((value) => value.sourceHash !== item.sourceHash))
        onSaved()
      }
    } catch {
      if (!controller.signal.aborted)
        setError('未保存：来源、配置可能变化，或内容不符合安全限制。请重新查找建议。')
    } finally {
      if (operation.current === controller) {
        operation.current = undefined
        setLoading(false)
      }
    }
  }
  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-medium">
          记忆建议{' '}
          <span className="ml-1 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
            来自当前会话
          </span>
        </h3>
        <Button
          size="sm"
          variant="outline"
          disabled={loading || disabled}
          onClick={() => void find()}
        >
          {loading ? '处理中…' : '查找建议'}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        本地规则识别已提交用户消息中的明确长期偏好，无额外模型请求，不自动保存。
      </p>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {checked && !items.length && (
        <p className="rounded-lg border p-3 text-xs text-muted-foreground" role="status">
          暂无未处理建议。你仍可手动添加记忆。
        </p>
      )}
      {items.map((item) => (
        <article key={item.sourceHash} className="space-y-2 rounded-lg border p-3">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-sm font-medium">建议保存</h4>
            <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
              待确认
            </span>
          </div>
          <label className="block text-xs text-muted-foreground">
            建议内容（可编辑）
            <Textarea
              aria-label="建议内容"
              className="mt-1 min-h-16 text-sm text-foreground"
              value={item.draft}
              maxLength={1000}
              disabled={loading || disabled}
              onChange={(e) =>
                setItems((old) =>
                  old.map((value) =>
                    value.sourceHash === item.sourceHash
                      ? { ...value, draft: e.target.value }
                      : value
                  )
                )
              }
            />
          </label>
          <div className="text-xs text-muted-foreground">来源 · 当前会话中你发送的消息</div>
          <blockquote className="break-words whitespace-pre-wrap border-l-2 bg-muted/40 p-2 text-sm">
            {item.excerpt}
          </blockquote>
          <div className="flex flex-wrap items-center gap-2 justify-end">
            <span className="mr-auto text-xs text-muted-foreground">仅同冻结配置 · 尚未保存</span>
            <Button
              size="sm"
              variant="ghost"
              disabled={loading || disabled}
              onClick={() =>
                setItems((old) => old.filter((value) => value.sourceHash !== item.sourceHash))
              }
            >
              忽略
            </Button>
            <Button
              size="sm"
              disabled={loading || disabled || !item.draft.trim()}
              onClick={() => void confirm(item)}
            >
              确认保存到记忆
            </Button>
          </div>
        </article>
      ))}
    </section>
  )
}
