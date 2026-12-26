import { useEffect, useState } from 'react'
import { GitBranch } from 'lucide-react'
import type { SessionLineage } from '@agent-workbench/protocol/api'
import { api, path } from '../../lib/api.ts'
import { Button } from '../ui/button.tsx'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../ui/dialog.tsx'

/** 展平真实树关系，遇到损坏或过深关系不无限递归。 */
export function lineageRows(value: SessionLineage) {
  const byId = new Map(value.nodes.map((node) => [node.id, node]))
  const children = new Map<string, typeof value.nodes>()
  for (const node of value.nodes) {
    if (!node.parentSession) continue
    const siblings = children.get(node.parentSession) ?? []
    siblings.push(node)
    children.set(node.parentSession, siblings)
  }
  for (const siblings of children.values())
    siblings.sort((a, b) => a.created - b.created || a.id.localeCompare(b.id))
  const seen = new Set<string>()
  const rows: { node: SessionLineage['nodes'][number]; depth: number }[] = []
  function visit(id: string, depth: number) {
    const node = byId.get(id)
    if (!node || seen.has(id)) return
    seen.add(id)
    rows.push({ node, depth })
    for (const child of children.get(id) ?? []) visit(child.id, depth + 1)
  }
  visit(value.top, 0)
  for (const node of value.nodes) visit(node.id, 0)
  return rows
}

export function SessionLineageDialog({
  session,
  current,
  busy,
  onClose,
  onNavigate,
}: {
  session?: string
  current?: string
  busy: boolean
  onClose: () => void
  onNavigate: (id: string) => Promise<boolean>
}) {
  const [result, setResult] = useState<SessionLineage>()
  const [error, setError] = useState('')
  const [navigating, setNavigating] = useState(false)
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    setResult(undefined)
    setError('')
    if (!session) return
    const abort = new AbortController()
    void api<SessionLineage>(path(session) + '/lineage', undefined, abort.signal)
      .then((value) => {
        if (!abort.signal.aborted) setResult(value)
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(e instanceof Error ? e.message : '无法读取分支关系')
      })
    return () => abort.abort()
  }, [session, revision])
  return (
    <Dialog
      open={!!session}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent className="max-h-[85dvh] overflow-auto sm:max-w-2xl">
        <DialogTitle className="flex items-center gap-2">
          <GitBranch size={18} />
          会话分支历史
        </DialogTitle>
        <DialogDescription>
          仅展示真实父子关系，导航不会重新执行任务或复制审批、副作用记录。
        </DialogDescription>
        {error ? (
          <div role="alert" className="space-y-2 text-sm">
            <p>{error}</p>
            <Button variant="outline" onClick={() => setRevision((v) => v + 1)}>
              重新读取
            </Button>
          </div>
        ) : !result || result.requested !== session ? (
          <p role="status" className="text-sm text-muted-foreground">
            正在读取分支关系…
          </p>
        ) : (
          <>
            {(result.missingParent || result.cycle || result.truncated) && (
              <p role="status" className="rounded-lg border p-3 text-xs text-muted-foreground">
                {result.missingParent && '原父会话已删除或缺失；仅显示仍存在的关系。 '}
                {result.cycle && '检测到异常循环关系，已停止循环遍历。 '}
                {result.truncated && '关系超过 100 项，已保留所选路径并截断其余关系。'}
              </p>
            )}
            <ol className="space-y-2" aria-label="会话分支关系">
              {lineageRows(result).map(({ node, depth }) => (
                <li
                  key={node.id}
                  style={{ marginInlineStart: Math.min(3, depth) * 10 }}
                  className={
                    'flex min-w-0 items-center gap-2 rounded-lg border p-3 ' +
                    (node.id === current ? 'bg-muted' : '')
                  }
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
                      <span className="break-words">{node.title}</span>
                      {node.id === current && (
                        <span className="rounded bg-background px-1.5 py-0.5 text-[11px] text-muted-foreground">
                          当前
                        </span>
                      )}
                      {node.archived && (
                        <span className="text-[11px] text-muted-foreground">已归档</span>
                      )}
                      {!node.archived && node.readOnly && (
                        <span className="text-[11px] text-muted-foreground">只读</span>
                      )}
                    </div>
                    <div className="mt-1 text-xs text-muted-foreground">
                      {node.id === result.root
                        ? '根会话'
                        : node.parentMessage !== undefined
                          ? '源消息索引 ' + node.parentMessage
                          : node.parentSession
                            ? '完整历史分支'
                            : '可见起点'}
                      {' · '}
                      {node.modelLabel ??
                        node.model ??
                        (node.profile ? '配置 ' + node.profile + '（模型未知）' : '模型未知')}
                      {node.modelLabel && node.model && node.modelLabel !== node.model
                        ? ' / ' + node.model
                        : ''}
                      {' · '}
                      {new Date(node.created).toLocaleString('zh-CN')}
                    </div>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy || navigating || node.id === current}
                    aria-label={(node.readOnly ? '查看 ' : '打开 ') + node.title}
                    onClick={async () => {
                      setNavigating(true)
                      try {
                        if (await onNavigate(node.id)) onClose()
                      } finally {
                        setNavigating(false)
                      }
                    }}
                  >
                    {node.id === current ? '当前' : node.readOnly ? '查看' : '打开'}
                  </Button>
                </li>
              ))}
            </ol>
            <p className="text-xs text-muted-foreground">
              显示 {result.nodes.length} 个会话（最多 100
              项）。未返回的关系不会被推测；历史分支仍具有原来的独立权限和状态。
            </p>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
