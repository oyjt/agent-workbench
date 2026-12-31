import { Input } from '../ui/input.tsx'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Archive,
  Blocks,
  Settings2,
  SquareCheck,
  Download,
  Ellipsis,
  GitBranch,
  MessageSquarePlus,
  PanelLeftClose,
  Pencil,
  Pin,
  Search,
  Trash2,
} from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '../ui/dropdown-menu.tsx'
import { api, path, type Listing, type Session } from '../../lib/api.ts'
import { Button } from '../ui/button.tsx'
import { groupSessions } from '../../lib/session-groups.ts'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from '../ui/dialog.tsx'

type SessionRow = Listing['sessions'][number]
type Action = 'rename' | 'pin' | 'archive' | 'fork' | 'delete' | 'export' | 'export-md' | 'lineage'
interface Props {
  listing: Listing | null
  current: Session | null
  open: boolean
  collapsed: boolean
  footer: ReactNode
  onSearch: () => void
  onExtensions: () => void
  activity?: Record<
    string,
    { approval: number; attention: number; running: number; historicalUnknown?: number }
  >
  activityStale: boolean
  busy: boolean
  profile: string
  workspace: string
  query: string
  archived: boolean
  onClose: () => void
  onWorkspace: (id: string) => void
  onProfile: (id: string) => void
  onQuery: (query: string) => void
  onArchived: (archived: boolean) => void
  onCreate: () => void
  onSelect: (id: string) => void
  onAction: (session: SessionRow, action: Action, title?: string) => Promise<void>
}

export function SessionSidebar(props: Props) {
  const { listing, current, busy, open, collapsed } = props
  const sidebarRef = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!open || !matchMedia('(max-width:767px)').matches) return
    const previous = document.activeElement as HTMLElement | null
    const main = document.querySelector('main')
    const wasInert = main?.inert ?? false
    if (main) main.inert = true
    const timer = requestAnimationFrame(() =>
      sidebarRef.current?.querySelector<HTMLElement>('button')?.focus()
    )
    const handle = (event: KeyboardEvent) => {
      if (
        document.querySelector('[data-slot="dialog-content"]') ||
        document.querySelector('[role="menu"]')
      )
        return
      if (event.key === 'Escape') {
        event.preventDefault()
        props.onClose()
      }
      if (event.key === 'Tab') {
        const items = Array.from(
          sidebarRef.current?.querySelectorAll<HTMLElement>(
            'button:not(:disabled),a[href],input:not(:disabled),select:not(:disabled),[tabindex="0"]'
          ) ?? []
        ).filter((el) => el.getClientRects().length > 0)
        const first = items[0],
          last = items.at(-1)
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault()
          last?.focus()
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault()
          first?.focus()
        }
      }
    }
    window.addEventListener('keydown', handle)
    return () => {
      cancelAnimationFrame(timer)
      window.removeEventListener('keydown', handle)
      if (main) main.inert = wasInert
      if (previous?.isConnected && previous.getClientRects().length > 0) previous.focus()
    }
  }, [open])
  return (
    <>
      {open && (
        <button
          aria-label="关闭侧栏遮罩"
          onClick={props.onClose}
          className="fixed inset-0 z-20 bg-black/30 md:hidden"
        />
      )}
      <aside
        ref={sidebarRef}
        role={open ? 'dialog' : undefined}
        aria-modal={open || undefined}
        aria-label="会话导航"
        id="sidebar"
        className={
          (open ? 'flex' : 'hidden') +
          ' aw-sidebar fixed inset-y-0 left-0 z-30 md:static ' +
          (collapsed ? 'md:hidden' : 'md:flex')
        }
      >
        <div className="mb-4 flex h-10 items-center justify-between px-1.5">
          <div className="flex min-w-0 flex-1 items-center gap-1.5 text-[13px] font-semibold">
            <span className="grid shrink-0 size-6 place-items-center rounded-lg bg-muted text-foreground">
              <SquareCheck size={19} strokeWidth={1.75} />
            </span>
            <span className="truncate" title="Agent Workbench">
              Agent Workbench
            </span>
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            className="aw-action"
            aria-label="搜索会话"
            title="搜索会话 (Ctrl/⌘ K)"
            onClick={props.onSearch}
          >
            <Search size={17} />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="关闭侧栏"
            className="aw-action"
            onClick={props.onClose}
          >
            <PanelLeftClose size={17} />
          </Button>
        </div>
        <div className="mb-3 flex flex-col gap-1">
          <Button
            id="new-chat"
            variant="ghost"
            className="h-9 flex-1 justify-start text-foreground"
            disabled={busy}
            onClick={props.onCreate}
          >
            <MessageSquarePlus size={17} />
            新对话
          </Button>
          <Button
            variant="ghost"
            className="h-9 max-sm:h-11 justify-start text-foreground"
            onClick={props.onExtensions}
          >
            <Blocks size={17} />
            扩展管理
          </Button>
        </div>
        {props.activityStale && (
          <p role="status" className="px-2 pb-1 text-xs text-muted-foreground">
            会话状态待更新
          </p>
        )}
        <nav
          id="sessions"
          aria-label="历史会话"
          className="min-h-0 flex-1 space-y-1 overflow-y-auto"
        >
          {groupSessions(listing?.sessions ?? [], '').map((group) => (
            <section key={group.label} aria-label={group.label}>
              <h3 className="px-2 pb-1 pt-2 text-[11px] font-medium text-muted-foreground">
                {group.label}
              </h3>
              {group.sessions.map((session) => {
                const state = props.activity?.[session.id]
                const status =
                  state &&
                  [
                    state.approval ? state.approval + ' 待审批' : '',
                    state.attention ? state.attention + ' 需核实' : '',
                    state.running ? state.running + ' 运行中' : '',
                    state.historicalUnknown ? state.historicalUnknown + ' 历史副作用未核实' : '',
                  ].filter(Boolean)
                return (
                  <div
                    key={session.id}
                    className={
                      'group flex items-center gap-0.5 rounded-lg ' +
                      (current?.id === session.id ? 'bg-accent' : 'hover:bg-accent/60')
                    }
                  >
                    <button
                      className="min-w-0 flex-1 truncate rounded-lg px-2 py-2 text-left text-sm"
                      aria-current={current?.id === session.id ? 'page' : undefined}
                      disabled={busy}
                      title={session.title}
                      onClick={() => props.onSelect(session.id)}
                    >
                      {session.pinned && <Pin size={13} className="mr-1 inline text-primary" />}
                      {!session.compatible && (
                        <span className="mr-1 text-xs text-muted-foreground">只读</span>
                      )}
                      {session.title}
                    </button>
                    {!!status?.length && (
                      <span
                        className="max-w-24 truncate rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground"
                        title={status.join(' · ')}
                        aria-label={status.join(' · ')}
                      >
                        {status[0]}
                      </span>
                    )}
                    <SessionMenu session={session} busy={busy} onAction={props.onAction} />
                  </div>
                )
              })}
            </section>
          ))}
          {listing?.sessions.length === 0 && (
            <p className="p-4 text-center text-xs text-muted-foreground">没有匹配的会话</p>
          )}
        </nav>
        {Boolean(listing?.harness?.ui?.length) && (
          <div className="mt-2 space-y-1 text-xs">
            {listing!.harness!.ui!.map((u) => (
              <div key={u.id} className="rounded-md border bg-card p-2">
                {u.text}
              </div>
            ))}
          </div>
        )}
        <div className="mt-3 flex items-center gap-1 border-t pt-2">{props.footer}</div>
      </aside>
    </>
  )
}

export function SessionMenu({
  session,
  busy,
  onAction,
  header = false,
}: {
  session: SessionRow
  busy: boolean
  onAction: Props['onAction']
  header?: boolean
}) {
  const [dialog, setDialog] = useState<{ session: SessionRow; action: 'rename' | 'delete' } | null>(
    null
  )
  const [title, setTitle] = useState('')
  const [config, setConfig] = useState<Session | null>(null)
  const [configError, setConfigError] = useState('')
  const [configOpen, setConfigOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const selectAction = (session: SessionRow, action: Action) => {
    if (action === 'rename' || action === 'delete') {
      setTitle(session.title)
      setDialog({ session, action })
      return
    }
    void onAction(session, action)
  }
  async function confirm() {
    if (!dialog || saving) return
    setSaving(true)
    try {
      await onAction(dialog.session, dialog.action, title)
      setDialog(null)
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      {' '}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            className={
              header
                ? 'aw-action'
                : 'aw-action opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 md:group-has-[aria-current]:opacity-100'
            }
            aria-label={header ? '更多会话操作' : '会话操作 ' + session.title}
            disabled={busy}
          >
            <Ellipsis size={17} />
          </Button>
        </DropdownMenuTrigger>

        <DropdownMenuContent sideOffset={4} align="end" className="min-w-40">
          <DropdownMenuItem
            onSelect={() => {
              setConfigOpen(true)
              setConfig(null)
              setConfigError('')
              void api<Session>(path(session.id) + '?view=page')
                .then(setConfig)
                .catch((e) => setConfigError(String(e)))
            }}
          >
            <Settings2 size={15} />
            会话配置
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => selectAction(session, 'rename')}>
            <Pencil size={15} />
            重命名
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => selectAction(session, 'pin')}>
            <Pin size={15} />
            {session.pinned ? '取消置顶' : '置顶'}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => selectAction(session, 'archive')}>
            <Archive size={15} />
            {session.archived ? '取消归档' : '归档'}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => selectAction(session, 'lineage')}>
            <GitBranch size={15} />
            分支历史
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!session.compatible}
            onSelect={() => selectAction(session, 'fork')}
          >
            <GitBranch size={15} />
            创建分支
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => selectAction(session, 'export')}>
            <Download size={15} />
            导出 JSON
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => selectAction(session, 'export-md')}>
            <Download size={15} />
            导出 Markdown
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onSelect={() => selectAction(session, 'delete')}>
            <Trash2 size={15} />
            删除
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>{' '}
      <Dialog open={configOpen} onOpenChange={setConfigOpen}>
        <DialogContent>
          <DialogTitle>会话配置</DialogTitle>
          <DialogDescription>创建时绑定的执行配置。不改变已有权限。</DialogDescription>
          {configError ? (
            <p role="alert">{configError}</p>
          ) : !config ? (
            <p>正在读取…</p>
          ) : (
            <dl className="space-y-3 text-sm">
              <dt className="text-muted-foreground">当前模型</dt>
              <dd>
                {config.model?.provider} / {config.model?.model}
              </dd>
              <dt className="text-muted-foreground">Agent 预设</dt>
              <dd>{config.preset ?? '未绑定'}</dd>
              <dt className="text-muted-foreground">工作区与权限</dt>
              <dd>
                {config.workspaceInfo?.label ?? '未知'} ·{' '}
                {config.workspaceInfo?.mode === 'edit'
                  ? '可编辑'
                  : config.workspaceInfo?.mode === 'read-only'
                    ? '只读'
                    : '不访问文件'}
              </dd>
              <dd className="text-xs text-muted-foreground">
                实际执行权限由服务端策略与审批决定。
              </dd>
            </dl>
          )}
        </DialogContent>
      </Dialog>
      <Dialog
        open={!!dialog}
        onOpenChange={(v) => {
          if (!v) setDialog(null)
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogTitle>{dialog?.action === 'rename' ? '重命名会话' : '永久删除会话'}</DialogTitle>
          <DialogDescription>
            {dialog?.action === 'rename'
              ? '只修改显示标题，不改变运行记录。'
              : '会话、运行和本地审批记录会被删除；不会撤销已发生的外部操作。'}
          </DialogDescription>
          {dialog?.action === 'rename' && (
            <Input
              aria-label="会话名称"
              value={title}
              maxLength={120}
              onChange={(e) => setTitle(e.target.value)}
            />
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialog(null)}>
              取消
            </Button>
            <Button
              disabled={saving || (dialog?.action === 'rename' && !title.trim())}
              variant={dialog?.action === 'delete' ? 'destructive' : 'default'}
              onClick={() => void confirm()}
            >
              {dialog?.action === 'rename' ? '保存' : '删除会话'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
