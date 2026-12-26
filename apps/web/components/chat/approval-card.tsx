import { ShieldAlert, ChevronRight } from 'lucide-react'
import type { Approval } from '../../lib/api.ts'
import { toolInput, toolLabel } from '../../lib/tool-presentation.ts'
import { Button } from '../ui/button.tsx'
import { CodeOutput } from '../code-output.tsx'

/** 每个真实审批仅展示一次，常见操作先展示目标和变更；完整原始参数仍可展开核对。 */
export function ApprovalCard({
  approval,
  busy,
  onReply,
}: {
  approval: Approval
  busy: boolean
  onReply: (allow: boolean) => void
}) {
  const target = toolInput(approval.tool, approval.input)
  const changes =
    approval.input && typeof approval.input === 'object'
      ? (approval.input as Record<string, unknown>)
      : {}
  return (
    <section aria-label={'工具审批：' + approval.tool} className="rounded-lg border bg-card p-3">
      <div className="flex min-w-0 items-start gap-2">
        <ShieldAlert className="mt-0.5 size-4 shrink-0 text-warning" />
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-medium">
            {approval.decision === undefined
              ? '允许' + toolLabel(approval.tool) + '？'
              : toolLabel(approval.tool) + ' · ' + (approval.decision ? '已批准' : '已拒绝')}
          </h3>
          {target && <p className="mt-1 break-all text-xs text-muted-foreground">{target}</p>}
          {approval.tool === 'replace_text' && (
            <div className="mt-2 space-y-1 text-xs">
              {typeof changes.oldText === 'string' && (
                <p className="line-clamp-2 rounded bg-diff-remove px-2 py-1 break-words whitespace-pre-wrap">
                  原内容：{changes.oldText}
                </p>
              )}
              {typeof changes.newText === 'string' && (
                <p className="line-clamp-2 rounded bg-diff-add px-2 py-1 break-words whitespace-pre-wrap">
                  替换为：{changes.newText}
                </p>
              )}
            </div>
          )}
          <details className="group mt-2 text-xs text-muted-foreground" open={!target || undefined}>
            <summary className="flex cursor-pointer list-none items-center gap-1">
              <ChevronRight className="size-3.5 group-open:rotate-90" />
              详细参数 · {approval.tool}
            </summary>
            <div className="mt-2">
              <CodeOutput value={approval.input} />
            </div>
          </details>
        </div>
        {approval.decision === undefined && (
          <div className="flex shrink-0 flex-wrap gap-1 self-center">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => onReply(false)}
            >
              拒绝
            </Button>
            <Button type="button" size="sm" disabled={busy} onClick={() => onReply(true)}>
              批准
            </Button>
          </div>
        )}
      </div>
    </section>
  )
}
