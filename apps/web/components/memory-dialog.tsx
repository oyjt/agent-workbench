import { Textarea } from './ui/textarea.tsx'
import { Input } from './ui/input.tsx'
import { useEffect, useState } from 'react'
import { Pencil, Trash2 } from 'lucide-react'
import type { MemoryItem, Session } from '@agent-workbench/protocol/api'
import { api, path } from '../lib/api.ts'
import { Button } from './ui/button.tsx'
import { MemorySuggestions } from './memory-suggestions.tsx'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './ui/dialog.tsx'

export function MemoryDialog({
  current,
  requested,
}: {
  current: Session | null
  requested?: number
}) {
  const [dialog, setDialog] = useState(false)
  const [memories, setMemories] = useState<MemoryItem[]>([])
  const [query, setQuery] = useState('')
  const [draft, setDraft] = useState('')
  const [editing, setEditing] = useState<MemoryItem>()
  const [confirming, setConfirming] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [deleting, setDeleting] = useState('')
  const session = current?.id
  useEffect(() => {
    const abort = new AbortController()
    if (dialog && session) {
      setMemories([])
      void api<MemoryItem[]>(
        path(session) + '/memory?q=' + encodeURIComponent(query),
        undefined,
        abort.signal
      )
        .then((items) => {
          if (!abort.signal.aborted) {
            setMemories(items)
          }
        })
        .catch(() => {
          if (!abort.signal.aborted) setError('无法读取记忆')
        })
    }
    return () => abort.abort()
  }, [dialog, session, query, refresh])
  function show() {
    setQuery('')
    setDraft('')
    setEditing(undefined)
    setConfirming(false)
    setDeleting('')
    setError('')
    setDialog(true)
  }
  async function save() {
    if (!session || current?.readOnly || !draft.trim() || loading || !confirming) return
    setLoading(true)
    setError('')
    try {
      await api<MemoryItem>(
        path(session) + '/memory' + (editing ? '/' + encodeURIComponent(editing.id) + '/edit' : ''),
        { text: draft, confirmed: true, ...(editing ? { expectedVersion: editing.version } : {}) }
      )
      setDraft('')
      setEditing(undefined)
      setConfirming(false)
      setQuery('')
      setRefresh((n) => n + 1)
    } catch {
      setConfirming(false)
      setError(
        '保存失败：请检查长度、敏感凭据、重复内容或版本变化。若其他窗口已修改，请重新选择该记忆。'
      )
      setRefresh((n) => n + 1)
    } finally {
      setLoading(false)
    }
  }
  async function remove(id: string) {
    if (!session || loading) return
    setLoading(true)
    setError('')
    try {
      await api(path(session) + '/memory/' + encodeURIComponent(id) + '/delete', {})
      setDeleting('')
      setRefresh((n) => n + 1)
    } catch {
      setError('删除失败')
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => {
    setDraft('')
    setEditing(undefined)
    setConfirming(false)
    setDeleting('')
  }, [session])
  useEffect(() => {
    if (requested !== undefined) show()
  }, [requested])
  return (
    <>
      {' '}
      <Dialog
        open={dialog}
        onOpenChange={(open) => {
          if (!open && !loading) setDialog(false)
        }}
      >
        <DialogContent className="max-h-[85dvh] overflow-auto sm:max-w-xl">
          <DialogTitle>跨会话记忆</DialogTitle>
          <DialogDescription>
            只在相同模型与工作区配置内共享，由你显式保存。Agent
            只可按需搜索，不能自行修改记忆。不要保存凭据。
          </DialogDescription>
          {error && (
            <p role="alert" className="text-sm text-warning">
              {error}
            </p>
          )}
          {session && (
            <MemorySuggestions
              key={session}
              session={session}
              disabled={!!(current?.readOnly || current?.archived || loading)}
              onSaved={() => {
                setQuery('')
                setRefresh((n) => n + 1)
              }}
            />
          )}
          <div className="border-t" />
          <label className="block text-sm">
            {editing ? '编辑记忆' : '添加记忆'}
            <Textarea
              aria-label={editing ? '编辑记忆' : '添加记忆'}
              className="mt-2 min-h-16 resize-y"
              maxLength={1000}
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value)
                setConfirming(false)
              }}
              placeholder="例如：项目文档优先使用中文"
            />
          </label>
          <div className="flex gap-2 justify-end">
            {editing && (
              <Button
                size="sm"
                variant="ghost"
                disabled={loading}
                onClick={() => {
                  setEditing(undefined)
                  setDraft('')
                  setConfirming(false)
                }}
              >
                取消编辑
              </Button>
            )}
            <Button
              size="sm"
              disabled={loading || current?.readOnly || !draft.trim() || confirming}
              onClick={() => setConfirming(true)}
            >
              {editing ? '保存修改' : '保存记忆'}
            </Button>
          </div>
          {confirming && (
            <div
              role="region"
              aria-label="确认记忆保存"
              className="rounded-lg border p-3 space-y-2"
            >
              <p className="text-sm font-medium">
                {editing ? '确认修改此记忆？' : '确认保存此记忆？'}
              </p>
              <p className="text-xs text-muted-foreground">
                作用域：当前相同的冻结模型、工作区及权限配置。后续模型可能按需读取，不自动发送到其他配置。请勿保存密码或密钥。
              </p>
              <p className="max-h-32 overflow-auto whitespace-pre-wrap break-words text-sm">
                {draft.trim()}
              </p>
              <div className="flex justify-end gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={loading}
                  onClick={() => setConfirming(false)}
                >
                  取消
                </Button>
                <Button size="sm" disabled={loading} onClick={() => void save()}>
                  确认保存
                </Button>
              </div>
            </div>
          )}
          <label className="block text-sm">
            搜索已保存记忆
            <Input
              aria-label="搜索记忆"
              className="mt-2"
              value={query}
              onChange={(e) => {
                setError('')
                setQuery(e.target.value)
              }}
              maxLength={100}
            />
          </label>
          <div className="space-y-2">
            {!memories.length && (
              <p className="py-5 text-center text-sm text-muted-foreground">暂无匹配记忆</p>
            )}
            {memories.map((item) => (
              <div className="rounded-lg border p-3" key={item.id}>
                <div className="flex items-start gap-2">
                  <p className="min-w-0 flex-1 whitespace-pre-wrap break-words text-sm">
                    {item.text}
                  </p>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label="编辑这条记忆"
                    disabled={loading || current?.readOnly}
                    onClick={() => {
                      setEditing(item)
                      setDraft(item.text)
                      setConfirming(false)
                      setDeleting('')
                      setError('')
                    }}
                  >
                    <Pencil size={15} />
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label="删除记忆"
                    disabled={loading}
                    onClick={() => setDeleting(item.id)}
                  >
                    <Trash2 size={15} />
                  </Button>
                </div>
                <div className="mt-1 text-xs text-muted-foreground break-words space-y-0.5">
                  <p>
                    来源：
                    {item.source.kind === 'suggestion' ? '规则建议 · 用户确认保存' : '用户手动保存'}
                    {item.source.kind === 'suggestion' && item.source.messageIndex !== undefined
                      ? ' · 消息 #' + (item.source.messageIndex + 1)
                      : ''}
                    {item.source.title
                      ? ' · ' + item.source.title
                      : item.source.session
                        ? ' · 来源会话不可用'
                        : ' · 未记录来源会话'}
                  </p>
                  <p>作用域：相同冻结配置 · v{item.version}</p>
                  <p>
                    创建：{new Date(item.createdAt).toLocaleString('zh-CN')}
                    {item.lastEdited &&
                      ' · 修改：' +
                        new Date(item.updatedAt).toLocaleString('zh-CN') +
                        (item.lastEdited.title ? ' · ' + item.lastEdited.title : '')}
                  </p>
                </div>
                {deleting === item.id && (
                  <div className="mt-2 flex items-center gap-2 text-sm">
                    <span>确认删除此记忆？</span>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={loading}
                      onClick={() => void remove(item.id)}
                    >
                      确认删除
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setDeleting('')}>
                      取消
                    </Button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
