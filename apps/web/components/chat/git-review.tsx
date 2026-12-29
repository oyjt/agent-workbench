import { SelectField, SelectOption } from '../ui/select-field.tsx'
import { useEffect, useState } from 'react'
import { GitBranch, RefreshCw } from 'lucide-react'
import type { GitDiff, GitReview, GitReviewFile, GitSnapshot } from '@agent-workbench/protocol/git'
import { api, path, statusName } from '../../lib/api.ts'
import { Button } from '../ui/button.tsx'
import { CodeOutput } from '../code-output.tsx'

type ReviewResponse = { reviews: { run: string; status: string }[]; review?: GitReview }
const states: Record<string, string> = {
  '.': '无变化',
  '?': '未跟踪',
  A: '新增',
  M: '修改',
  D: '删除',
  R: '重命名',
  C: '复制',
  T: '类型变化',
  U: '冲突',
}
const origin = {
  preexisting: '运行前已有变更',
  native: '已验证原生 Agent 贡献',
  mixed: '混合或部分归因',
  unattributed: '运行期间变化 · 来源未核实',
}
const time = (value: number) => new Date(value).toLocaleString('zh-CN')
function DiffView({ diff, label }: { diff: GitDiff; label: string }) {
  return (
    <div className="mt-2 space-y-1">
      <p className="font-medium">
        {label} ·{' '}
        {diff.added === null || diff.removed === null
          ? '统计未知'
          : `+${diff.added} / −${diff.removed}`}
      </p>
      {diff.diff ? (
        <CodeOutput value={diff.diff} title="Unified Diff" />
      ) : (
        <p className="text-muted-foreground">
          {diff.diff === null ? '差异不可安全展示或超出上限。' : '无文本变化。'}
        </p>
      )}
    </div>
  )
}
function SnapshotFile({ file }: { file: GitReviewFile }) {
  return (
    <details className="rounded-lg border p-2 text-xs">
      <summary className="cursor-pointer list-none">
        <div className="flex items-start justify-between gap-2">
          <span className="font-medium break-all">
            {file.oldPath ? file.oldPath + ' → ' : ''}
            {file.path}
          </span>
          <span className="shrink-0 font-mono">
            {file.index}
            {file.worktree}
          </span>
        </div>
        <div className="mt-1 text-muted-foreground">
          暂存：{states[file.index] ?? file.index} · 工作区：
          {states[file.worktree] ?? file.worktree}
        </div>
        {file.origin && <p className="mt-1">{origin[file.origin]}</p>}
      </summary>
      {file.previousIndex !== undefined && (
        <p className="mt-2 text-muted-foreground">
          原状态：{file.previousIndex}
          {file.previousWorktree}
        </p>
      )}
      {file.staged && <DiffView diff={file.staged} label="暂存差异" />}
      {file.unstaged && <DiffView diff={file.unstaged} label="未暂存差异" />}
      {!file.staged && !file.unstaged && (
        <p className="mt-2 text-muted-foreground">仅有状态或摘要，未取得可安全展示的文本差异。</p>
      )}
    </details>
  )
}
function Snapshot({ snapshot }: { snapshot: GitSnapshot }) {
  return (
    <div className="space-y-2 text-xs">
      <div className="flex flex-wrap items-center gap-1 text-muted-foreground">
        <span>{snapshot.branch ?? '分支未知'}</span>
        <span>·</span>
        <span className="font-mono">{snapshot.head?.slice(0, 12) ?? 'HEAD 未确认'}</span>
        <span>· {time(snapshot.observedAt)}</span>
      </div>
      {snapshot.state !== 'available' && (
        <p role="status" className="text-warning">
          {snapshot.state === 'partial'
            ? '有限快照：部分文件或差异无法核实。'
            : 'Git 状态不可用或受限。'}
        </p>
      )}
      {snapshot.files.map((file) => (
        <SnapshotFile key={`${file.path}:${file.oldPath ?? ''}`} file={file} />
      ))}
      {snapshot.state === 'available' && !snapshot.files.length && (
        <p className="text-muted-foreground">此快照没有可见变更。</p>
      )}
    </div>
  )
}
/** 历史快照只读；用户点击刷新才读取当前工作区，不推断当前变更归属。 */
export function GitReviewPanel({
  session,
  revision,
  canRefresh,
}: {
  session: string
  revision: string
  canRefresh: boolean
}) {
  const [selected, setSelected] = useState('')
  const [data, setData] = useState<ReviewResponse>()
  const [live, setLive] = useState<GitSnapshot>()
  const [mode, setMode] = useState<'run' | 'live'>('run')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    const abort = new AbortController()
    setError('')
    void api<ReviewResponse>(
      path(session) + '/git/review' + (selected ? '?run=' + encodeURIComponent(selected) : ''),
      undefined,
      abort.signal
    )
      .then((value) => {
        if (!abort.signal.aborted) setData(value)
      })
      .catch(() => {
        if (!abort.signal.aborted) setError('无法读取 Git 运行快照。')
      })
    return () => abort.abort()
  }, [session, revision, selected])
  async function refresh() {
    if (!canRefresh || loading) return
    setLoading(true)
    setError('')
    try {
      const snapshot = await api<GitSnapshot>(path(session) + '/workspace/git')
      setLive(snapshot)
      setMode('live')
    } catch {
      setError('工作区 Git 审查不可用或权限受限。')
    } finally {
      setLoading(false)
    }
  }
  const review = data?.review
  return (
    <section aria-label="Git 变更审查" className="space-y-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-sm font-medium">
          <GitBranch size={16} />
          Git 变更审查
        </h3>
        {canRefresh && (
          <Button size="sm" variant="ghost" disabled={loading} onClick={() => void refresh()}>
            <RefreshCw size={14} />
            刷新工作区
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-warning">
          {error}
        </p>
      )}
      {mode === 'live' && live && (
        <>
          <Button size="sm" variant="outline" onClick={() => setMode('run')}>
            返回运行快照
          </Button>
          <p className="text-muted-foreground">当前工作区 · 不推断变更来源</p>
          <Snapshot snapshot={live} />
        </>
      )}
      {mode === 'run' && (
        <>
          {!!data?.reviews.length && (
            <SelectField
              className="text-xs"
              aria-label="Git 运行快照"
              value={review?.run ?? ''}
              onValueChange={(nextValue) => setSelected(nextValue)}
            >
              {data.reviews.map((item) => (
                <SelectOption key={item.run} value={item.run}>
                  {statusName(item.status)} · {item.run.slice(0, 8)}
                </SelectOption>
              ))}
            </SelectField>
          )}
          {review ? (
            <>
              <p className="text-muted-foreground">
                运行前基线：{time(review.baseline.observedAt)} ·{' '}
                {review.baseline.state === 'available'
                  ? `${review.baseline.files.length} 项可见变更`
                  : '未完全核实'}
              </p>
              <p>
                {review.latest ? '最近运行快照' : '运行前快照'}
                {review.pendingJobs ? ' · 后台任务尚未确认完成' : ''}
              </p>
              <Snapshot snapshot={review.latest ?? review.baseline} />
              <p className="text-muted-foreground">
                来源仅依据真实原生文件账本；不推断所有命令或外部工具副作用。
              </p>
            </>
          ) : (
            <p className="text-muted-foreground">暂无运行 Git 快照。</p>
          )}
        </>
      )}
    </section>
  )
}
