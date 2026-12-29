import { SelectField, SelectOption } from './ui/select-field.tsx'
import { Textarea } from './ui/textarea.tsx'
import { Input } from './ui/input.tsx'
import { useEffect, useState } from 'react'
import { Pencil, RefreshCw, Trash2 } from 'lucide-react'
import type { MemoryItem, Session } from '@agent-workbench/protocol/api'
import type { TaskCenterItem, TaskFilter } from '@agent-workbench/protocol/run'
import { api, path, statusName } from '../lib/api.ts'
import { Button } from './ui/button.tsx'
import type { TaskPulseView } from '../hooks/use-task-pulse.ts'
import { MemorySuggestions } from './memory-suggestions.tsx'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './ui/dialog.tsx'

export function WorkbenchCenter({
  current,
  busy,
  onSelect,
  requested,
  pulseView,
}: {
  current: Session | null
  busy: boolean
  onSelect: (id: string, approvalRun?: string) => void
  requested?: { kind: 'tasks' | 'memory'; seq: number; status?: TaskFilter['status'] }
  pulseView?: TaskPulseView
}) {
  const [dialog, setDialog] = useState<'tasks' | 'memory' | null>(null)
  const [tasks, setTasks] = useState<TaskCenterItem[]>([])
  const [memories, setMemories] = useState<MemoryItem[]>([])
  const [query, setQuery] = useState('')
  const [draft, setDraft] = useState('')
  const [editing, setEditing] = useState<MemoryItem>()
  const [confirming, setConfirming] = useState(false)
  const [taskStatus, setTaskStatus] = useState<TaskFilter['status']>('active')
  const [taskKind, setTaskKind] = useState<TaskFilter['kind']>('all')
  const [taskLoading, setTaskLoading] = useState(false)
  const [taskUpdated, setTaskUpdated] = useState<number>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [deleting, setDeleting] = useState('')
  const session = current?.id
  useEffect(() => {
    const abort = new AbortController()
    if (dialog === 'tasks') {
      let inFlight = false
      setTasks([])
      setTaskUpdated(undefined)
      setTaskLoading(true)
      const load = async () => {
        if (inFlight || abort.signal.aborted) return
        inFlight = true
        try {
          const items = await api<TaskCenterItem[]>(
            '/api/tasks?' + new URLSearchParams({ status: taskStatus, kind: taskKind }),
            undefined,
            abort.signal
          )
          if (!abort.signal.aborted) {
            setTasks(items)
            setError('')
            setTaskUpdated(Date.now())
          }
        } catch {
          if (!abort.signal.aborted) setError('任务更新失败；保留上次读取的数据')
        } finally {
          inFlight = false
          if (!abort.signal.aborted) setTaskLoading(false)
        }
      }
      void load()
      const timer = setInterval(() => void load(), 1800)
      return () => {
        abort.abort()
        clearInterval(timer)
      }
    }
    if (dialog === 'memory' && session) {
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
  }, [dialog, session, query, refresh, taskStatus, taskKind])
  function show(value: 'tasks' | 'memory') {
    setQuery('')
    setDraft('')
    setEditing(undefined)
    setConfirming(false)
    setDeleting('')
    setError('')
    setDialog(value)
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
    if (requested) {
      show(requested.kind)
      if (requested.kind === 'tasks' && requested.status) setTaskStatus(requested.status)
    }
  }, [requested?.seq])
  return (
    <>
      {' '}
      <Dialog
        open={dialog !== null}
        onOpenChange={(open) => {
          if (!open && !loading) setDialog(null)
        }}
      >
        <DialogContent className="max-h-[85dvh] overflow-auto sm:max-w-xl">
          <DialogTitle>{dialog === 'tasks' ? '任务中心' : '跨会话记忆'}</DialogTitle>
          <DialogDescription>
            {dialog === 'tasks'
              ? '查看各会话真实的运行、后台命令及待审批任务。进入对应会话操作，不重复启动任务。'
              : '只在相同模型与工作区配置内共享，由你显式保存。Agent 只可按需搜索，不能自行修改记忆。不要保存凭据。'}
          </DialogDescription>
          {error && (
            <p role="alert" className="text-sm text-warning">
              {error}
            </p>
          )}
          {dialog === 'tasks' ? (
            <>
              {pulseView?.pulse && (
                <div
                  aria-label="全局任务状态"
                  className="grid grid-cols-2 gap-2 rounded-lg border p-3 text-sm sm:grid-cols-4"
                >
                  {(
                    [
                      ['running', '运行中', 'active'],
                      ['approval', '待审批', 'approval'],
                      ['attention', '需核实', 'attention'],
                      ['finished', '已结束', 'finished'],
                    ] as const
                  ).map(([key, label, status]) => (
                    <button
                      key={key}
                      className="rounded px-1 text-left hover:bg-muted"
                      onClick={() => setTaskStatus(status)}
                    >
                      <span className="block text-xs text-muted-foreground">{label}</span>
                      <strong>
                        {pulseView.pulse!.truncated ? '≥' : ''}
                        {pulseView.pulse!.counts[key]}
                      </strong>
                    </button>
                  ))}
                  <p className="col-span-full text-xs text-muted-foreground">
                    {pulseView.pulse.truncated
                      ? '最多采样100项，计数为下界。'
                      : '当前真实任务状态采样。'}
                    {pulseView.stale ? ' 更新失败，显示上一次状态。' : ''}
                  </p>
                </div>
              )}
              {pulseView && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3">
                  <div>
                    <p className="text-sm font-medium">浏览器提醒</p>
                    <p className="text-xs text-muted-foreground">
                      页面打开时提醒状态变化，关闭后不保证送达；仅显示通用状态。
                    </p>
                    {pulseView.browserState === 'denied' && (
                      <p className="text-xs text-muted-foreground">
                        浏览器已拒绝，仍使用页面内提醒。
                      </p>
                    )}
                    {pulseView.browserState === 'unsupported' && (
                      <p className="text-xs text-muted-foreground">
                        当前环境不支持，仍使用页面内提醒。
                      </p>
                    )}
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={pulseView.browserState === 'unsupported'}
                    onClick={() => void pulseView.toggleBrowser()}
                  >
                    {pulseView.browserState === 'enabled'
                      ? '关闭浏览器提醒'
                      : pulseView.browserState === 'denied'
                        ? '检查浏览器权限'
                        : '启用浏览器提醒'}
                  </Button>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2">
                {(
                  [
                    { value: 'active', label: '进行中' },
                    { value: 'approval', label: '待审批' },
                    { value: 'attention', label: '需关注' },
                    { value: 'finished', label: '已结束' },
                    { value: 'all', label: '全部任务' },
                  ] as const
                ).map((item) => (
                  <Button
                    key={item.value}
                    size="sm"
                    aria-pressed={taskStatus === item.value}
                    variant={taskStatus === item.value ? 'secondary' : 'ghost'}
                    onClick={() => setTaskStatus(item.value)}
                  >
                    {item.label}
                  </Button>
                ))}
                <Button
                  size="icon-sm"
                  variant="ghost"
                  className="ml-auto"
                  aria-label="刷新任务"
                  onClick={() => setRefresh((n) => n + 1)}
                >
                  <RefreshCw size={15} />
                </Button>
              </div>
              <div className="flex items-center gap-3 text-xs text-muted-foreground">
                <label className="flex items-center gap-1">
                  类型{' '}
                  <SelectField
                    className="h-8 text-xs w-auto"
                    aria-label="任务类型"
                    value={taskKind}
                    onValueChange={(nextValue) => setTaskKind(nextValue as TaskFilter['kind'])}
                  >
                    <SelectOption value="all">全部</SelectOption>
                    <SelectOption value="run">会话运行</SelectOption>
                    <SelectOption value="job">后台命令</SelectOption>
                  </SelectField>
                </label>
                <span className="ml-auto text-right">
                  {taskLoading ? '正在读取…' : tasks.length + ' 项（最多 100 项）'}
                  {taskUpdated ? ' · ' + new Date(taskUpdated).toLocaleTimeString('zh-CN') : ''}
                </span>
              </div>
              <div className="space-y-2">
                {!tasks.length && !taskLoading && (
                  <p className="py-5 text-center text-sm text-muted-foreground">暂无任务</p>
                )}
                {tasks.map((item) => (
                  <div
                    key={item.kind + item.id}
                    className="flex flex-wrap sm:flex-nowrap items-center gap-3 rounded-lg border p-3 text-sm"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium" title={item.title}>
                        {item.title}
                      </div>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {item.kind === 'job' ? '后台命令' : '会话运行'} · {statusName(item.status)}{' '}
                        · {new Date(item.updatedAt).toLocaleString('zh-CN')}
                        {item.pendingApprovals ? ' · 待审批 ' + item.pendingApprovals + ' 项' : ''}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1 flex-wrap">
                      {item.pendingApprovals > 0 && (
                        <Button
                          size="sm"
                          disabled={busy}
                          onClick={() => {
                            setDialog(null)
                            onSelect(item.session, item.run)
                          }}
                        >
                          处理审批
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => {
                          setDialog(null)
                          onSelect(item.session)
                        }}
                      >
                        打开会话
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <>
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
                        {item.source.kind === 'suggestion'
                          ? '规则建议 · 用户确认保存'
                          : '用户手动保存'}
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
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  )
}
