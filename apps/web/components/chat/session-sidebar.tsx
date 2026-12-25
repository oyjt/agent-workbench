import { useRef, useState } from 'react'
import {
  Archive,
  BrainCircuit,
  Download,
  Ellipsis,
  FileUp,
  GitBranch,
  MessageSquarePlus,
  PanelLeftClose,
  Pencil,
  Pin,
  Search,
  Trash2,
} from 'lucide-react'
import { DropdownMenu } from 'radix-ui'
import type { Listing, Session } from '../../lib/api.ts'
import { Button } from '../ui/button.tsx'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from '../ui/dialog.tsx'

type SessionRow = Listing['sessions'][number]
type Action = 'rename' | 'pin' | 'archive' | 'fork' | 'delete' | 'export' | 'export-md'
interface Props {
  listing: Listing | null
  current: Session | null
  open: boolean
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
  onImport: (file: File) => Promise<void>
  onAction: (session: SessionRow, action: Action, title?: string) => Promise<void>
}
const itemClass =
  'flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-sm outline-none select-none data-[highlighted]:bg-accent data-[disabled]:opacity-40'

export function SessionSidebar(props: Props) {
  const { listing, current, busy, open, profile, workspace, query, archived } = props
  const upload = useRef<HTMLInputElement>(null)
  const [dialog, setDialog] = useState<{ session: SessionRow; action: 'rename' | 'delete' } | null>(
    null
  )
  const [title, setTitle] = useState('')
  const [saving, setSaving] = useState(false)
  const selectAction = (session: SessionRow, action: Action) => {
    if (action === 'rename' || action === 'delete') {
      setTitle(session.title)
      setDialog({ session, action })
      return
    }
    void props.onAction(session, action)
  }
  async function confirm() {
    if (!dialog || saving) return
    setSaving(true)
    try {
      await props.onAction(dialog.session, dialog.action, title)
      setDialog(null)
    } finally {
      setSaving(false)
    }
  }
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
        id="sidebar"
        className={
          (open ? 'flex' : 'hidden') +
          ' fixed inset-y-0 left-0 z-30 w-[272px] shrink-0 flex-col border-r bg-sidebar px-3 py-4 md:static md:flex'
        }
      >
        <div className="mb-5 flex items-center justify-between px-2">
          <div className="flex items-center gap-2.5 font-semibold">
            <span className="grid size-9 place-items-center rounded-xl bg-primary text-primary-foreground">
              <BrainCircuit size={19} />
            </span>
            Workbench
          </div>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="关闭侧栏"
            className="md:hidden"
            onClick={props.onClose}
          >
            <PanelLeftClose size={17} />
          </Button>
        </div>
        {listing?.workspaces && listing.workspaces.length > 1 && (
          <label className="mb-2 block text-xs text-muted-foreground">
            新会话工作区
            <select
              aria-label="新会话工作区"
              className="mt-1 w-full rounded-lg border bg-card p-2 text-xs text-foreground"
              value={workspace}
              disabled={busy}
              onChange={(e) => props.onWorkspace(e.target.value)}
            >
              {listing.workspaces.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.label} · {w.mode === 'off' ? '聊天' : w.mode === 'read-only' ? '只读' : '编辑'}
                </option>
              ))}
            </select>
          </label>
        )}
        {listing?.profiles && listing.profiles.length > 1 && (
          <label className="mb-2 block text-xs text-muted-foreground">
            新会话模型
            <select
              aria-label="新会话模型"
              className="mt-1 w-full rounded-lg border bg-card p-2 text-xs text-foreground"
              value={profile}
              disabled={busy}
              onChange={(e) => props.onProfile(e.target.value)}
            >
              {listing.profiles.map((p) => (
                <option key={p.id} value={p.id} disabled={!p.available}>
                  {p.label}
                  {p.available ? '' : '（缺少凭据）'}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="mb-3 flex gap-2">
          <Button
            id="new-chat"
            variant="outline"
            className="h-10 flex-1 justify-start bg-card"
            disabled={busy}
            onClick={props.onCreate}
          >
            <MessageSquarePlus size={17} />
            新对话
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label="导入会话"
            title="导入会话"
            disabled={busy}
            onClick={() => upload.current?.click()}
          >
            <FileUp size={18} />
          </Button>
          <input
            type="file"
            accept=".json,application/json"
            aria-label="导入会话文件"
            ref={upload}
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (file) void props.onImport(file)
              e.target.value = ''
            }}
          />
        </div>
        <label className="relative mb-2 block">
          <Search className="absolute top-2.5 left-2.5 text-muted-foreground" size={15} />
          <input
            aria-label="搜索会话"
            value={query}
            onChange={(e) => props.onQuery(e.target.value)}
            placeholder="搜索会话"
            maxLength={100}
            className="h-9 w-full rounded-lg border bg-card pr-3 pl-8 text-sm outline-none"
          />
        </label>
        <div className="mb-2 flex items-center justify-between px-2 text-xs text-muted-foreground">
          <span>{archived ? '已归档' : '历史会话'}</span>
          <button
            type="button"
            className="rounded px-1.5 py-1 hover:bg-accent"
            aria-pressed={archived}
            onClick={() => props.onArchived(!archived)}
          >
            <Archive className="mr-1 inline size-3.5" />
            {archived ? '返回历史' : '归档'}
          </button>
        </div>
        <nav
          id="sessions"
          aria-label="历史会话"
          className="min-h-0 flex-1 space-y-1 overflow-y-auto"
        >
          {listing?.sessions.map((session) => (
            <div
              key={session.id}
              className={
                'group flex items-center gap-0.5 rounded-lg ' +
                (current?.id === session.id ? 'bg-accent' : 'hover:bg-accent/60')
              }
            >
              <button
                className="min-w-0 flex-1 truncate rounded-lg px-2.5 py-2.5 text-left text-sm"
                disabled={busy}
                title={session.title}
                onClick={() => props.onSelect(session.id)}
              >
                {session.pinned && <Pin size={13} className="mr-1 inline text-primary" />}
                {!session.compatible && (
                  <span className="mr-1 text-xs text-muted-foreground">只读</span>
                )}
                {session.title}
                {listing?.workspaces && listing.workspaces.length > 1 && (
                  <span className="block truncate text-[11px] text-muted-foreground">
                    {listing.workspaces.find((w) => w.id === session.workspace)?.label ??
                      '独立会话'}
                  </span>
                )}
              </button>
              <DropdownMenu.Root>
                <DropdownMenu.Trigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={'会话操作 ' + session.title}
                    disabled={busy}
                  >
                    <Ellipsis size={17} />
                  </Button>
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content
                    sideOffset={4}
                    align="end"
                    className="z-50 min-w-40 rounded-xl border bg-popover p-1 shadow-lg"
                  >
                    <DropdownMenu.Item
                      className={itemClass}
                      onSelect={() => selectAction(session, 'rename')}
                    >
                      <Pencil size={15} />
                      重命名
                    </DropdownMenu.Item>
                    <DropdownMenu.Item
                      className={itemClass}
                      onSelect={() => selectAction(session, 'pin')}
                    >
                      <Pin size={15} />
                      {session.pinned ? '取消置顶' : '置顶'}
                    </DropdownMenu.Item>
                    <DropdownMenu.Item
                      className={itemClass}
                      onSelect={() => selectAction(session, 'archive')}
                    >
                      <Archive size={15} />
                      {session.archived ? '取消归档' : '归档'}
                    </DropdownMenu.Item>
                    <DropdownMenu.Item
                      className={itemClass}
                      disabled={!session.compatible}
                      onSelect={() => selectAction(session, 'fork')}
                    >
                      <GitBranch size={15} />
                      创建分支
                    </DropdownMenu.Item>
                    <DropdownMenu.Item
                      className={itemClass}
                      onSelect={() => selectAction(session, 'export')}
                    >
                      <Download size={15} />
                      导出 JSON
                    </DropdownMenu.Item>
                    <DropdownMenu.Item
                      className={itemClass}
                      onSelect={() => selectAction(session, 'export-md')}
                    >
                      <Download size={15} />
                      导出 Markdown
                    </DropdownMenu.Item>
                    <DropdownMenu.Separator className="my-1 border-t" />
                    <DropdownMenu.Item
                      className={itemClass + ' text-error'}
                      onSelect={() => selectAction(session, 'delete')}
                    >
                      <Trash2 size={15} />
                      删除
                    </DropdownMenu.Item>
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
            </div>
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
        <div className="mt-4 border-t px-3 pt-4 text-xs leading-relaxed text-muted-foreground">
          <span className="mr-1 inline-block size-2 rounded-full bg-success" />
          本地工作台 · SQLite
          <br />
          模型凭据保留在服务端
        </div>
      </aside>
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
            <input
              aria-label="会话名称"
              value={title}
              maxLength={120}
              onChange={(e) => setTitle(e.target.value)}
              className="rounded-lg border bg-card px-3 py-2 text-sm"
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
