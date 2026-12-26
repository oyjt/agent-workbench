import { useEffect, useState } from 'react'
import type { FileChange } from '@agent-workbench/protocol/api'
import { api, path } from '../../lib/api.ts'
import { CodeOutput } from '../code-output.tsx'
const labels: Record<FileChange['status'], string> = {
  proposed: '拟议变更 · 未写入',
  approved: '已批准 · 尚未确认写入',
  applied: '实际变更 · 已验证',
  'no-change': '已完成 · 内容无变化',
  rejected: '已拒绝 · 未执行',
  stale: '版本已失效 · 旧审批不可复用',
  unavailable: '拟议内容无法验证 · 不允许批准',
  uncertain: '执行结果未核实',
  abandoned: '已放弃 · 非成功变更',
}
/** 仅显示已登记的原生工具变更，不扫描工作区、不声称覆盖 Shell/MCP。 */
export function FileChanges({ session, revision }: { session: string; revision: string }) {
  const [changes, setChanges] = useState<FileChange[]>([])
  const [error, setError] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    setError(false)
    void api<FileChange[]>(path(session) + '/file-changes', undefined, controller.signal)
      .then((items) => {
        if (!controller.signal.aborted) setChanges(items)
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(true)
      })
    return () => controller.abort()
  }, [session, revision])
  return (
    <section aria-label="文件变更" className="space-y-2">
      <h3 className="font-medium text-sm">文件变更</h3>
      <p className="text-xs text-muted-foreground">
        原生创建、修改工具 · 最近 100 条记录；不包含 MCP 或命令中的文件操作。
      </p>
      {error && (
        <p role="alert" className="text-warning text-xs">
          无法加载文件变更。
        </p>
      )}
      {changes.map((change) => (
        <ChangeDetail key={change.run + ':' + change.callId} change={change} />
      ))}
    </section>
  )
}

function ChangeDetail({ change }: { change: FileChange }) {
  const [expanded, setExpanded] = useState(false)
  return (
    <details
      className="rounded-lg border p-3 text-xs"
      onToggle={(e) => setExpanded(e.currentTarget.open)}
    >
      <summary className="cursor-pointer">
        <span className="font-medium break-all">
          {change.proposal?.path ?? '无法验证的文件操作'}
        </span>
        {change.proposal && (
          <span className="text-muted-foreground ml-2">
            {change.proposal.operation === 'create' ? '新建' : '修改'}
          </span>
        )}
        <span
          className={
            'block mt-1 ' + (change.status === 'applied' ? 'text-success' : 'text-muted-foreground')
          }
        >
          {labels[change.status]}
        </span>
        {change.proposal && (
          <span className="block mt-1">
            {change.proposal.added === null
              ? '增删行数未知'
              : '+' + change.proposal.added + ' / −' + change.proposal.removed}
          </span>
        )}
      </summary>
      {expanded && (
        <div className="mt-2">
          {change.proposal?.diff ? (
            <CodeOutput
              title={
                change.status === 'applied'
                  ? '实际 Unified Diff'
                  : '拟议 Unified Diff（非实际结果）'
              }
              value={change.proposal.diff}
            />
          ) : (
            <p className="text-muted-foreground">
              {change.proposal?.changed === false
                ? '内容无变化'
                : '差异不可展示，仅保留可核实元数据。'}
            </p>
          )}
        </div>
      )}
    </details>
  )
}
