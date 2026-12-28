import type { AppStore, ChatRun } from './index.ts'
import type { GitService } from '../workspace/git.ts'
import type { GitReview, GitSnapshot } from '@agent-workbench/protocol/git'
import type { FileChangeProposal } from '@agent-workbench/protocol/api'

const parse = (value: unknown) => JSON.parse(String(value)) as GitSnapshot
type Native = FileChangeProposal
function writes(store: AppStore, run: string): Native[] {
  const rows = store.db
    .prepare(`
    SELECT f.proposal FROM file_changes f
    JOIN effects e ON e.run=f.run AND e.call_id=f.call_id AND e.status='done'
    JOIN run_events event ON event.run=f.run AND event.type='tool.completed' AND json_extract(event.data,'$.callId')=f.call_id
    WHERE f.run=? AND f.applied=1 AND f.invalidated=0 AND f.proposal IS NOT NULL ORDER BY event.id LIMIT 101
  `)
    .all(run)
  // Bounded evidence. More than 100 native writes means don't assert a complete chain.
  if (rows.length > 100) return []
  return rows
    .map((row) => JSON.parse(String(row.proposal)) as Native)
    .filter((proposal) => proposal.changed)
}
/** 仅实际完成的原生文件工具链可用于归因。Git 状态差异不能证明用户、命令或其他外部操作的作者。 */
export function attributeGitChanges(
  baseline: GitSnapshot,
  latest: GitSnapshot,
  native: readonly Native[]
) {
  const old = new Map(baseline.files.map((file) => [file.path, file]))
  const known = new Map<string, Native[]>()
  for (const proposal of native) {
    const previous = known.get(proposal.path) ?? []
    previous.push(proposal)
    known.set(proposal.path, previous)
  }
  const stable =
    baseline.state === 'available' && latest.state === 'available' && baseline.head === latest.head
  for (const current of latest.files) {
    const before = old.get(current.path),
      chain = known.get(current.path) ?? []
    if (before) {
      current.previousIndex = before.index
      current.previousWorktree = before.worktree
    }
    const original = before ? before.sha256 : current.headSha256
    const sameIndex =
      !before || (before.indexOid === current.indexOid && before.index === current.index)
    const source = before
      ? before.sha256 !== undefined &&
        before.sha256 === current.sha256 &&
        sameIndex &&
        before.worktree === current.worktree &&
        before.oldPath === current.oldPath
      : false
    if (chain.length) {
      const connected =
        stable &&
        original !== undefined &&
        chain[0].beforeSha === original &&
        chain.every((step, i) => i === 0 || step.beforeSha === chain[i - 1].afterSha) &&
        chain.at(-1)!.afterSha === current.sha256
      current.origin =
        (connected && !before && current.index === '.') ||
        (connected && !before && current.index === '?')
          ? 'native'
          : 'mixed'
    } else current.origin = stable && source ? 'preexisting' : 'unattributed'
  }
  return latest
}

export async function captureGitBaseline(
  store: AppStore,
  run: ChatRun,
  git: GitService,
  signal?: AbortSignal
) {
  if (store.db.prepare('SELECT 1 FROM run_git_reviews WHERE run=?').get(run.id)) return
  const snapshot: GitSnapshot =
    run.attempts === 1
      ? await git.capture(signal)
      : { observedAt: Date.now(), state: 'unavailable', head: null, branch: null, files: [] }
  // 缺失旧基线（例如中断或旧会话）不能在恢复后伪造任务开始前状态。
  // 原始基线仅首次领取；恢复绝不覆盖。
  store.db
    .prepare(`INSERT OR IGNORE INTO run_git_reviews(run,baseline,status)
    SELECT id,?,'running' FROM chat_runs WHERE id=? AND owner=? AND status='running'`)
    .run(JSON.stringify(snapshot), run.id, store.owner)
}
export async function captureGitLatest(store: AppStore, run: ChatRun, git: GitService) {
  const attempt = run.attempts
  const initial = store.db.prepare('SELECT status,attempts FROM chat_runs WHERE id=?').get(run.id)
  if (!initial || Number(initial.attempts) !== attempt) return
  const row = store.db.prepare('SELECT baseline FROM run_git_reviews WHERE run=?').get(run.id)
  if (!row) return
  const baseline = parse(row.baseline),
    native = writes(store, run.id)
  const latest = await git.capture(undefined, true, [
    ...baseline.files.map((file) => file.path),
    ...native.map((proposal) => proposal.path),
  ])
  const attributed = attributeGitChanges(baseline, latest, native)
  const pending = store.db
    .prepare("SELECT 1 FROM background_jobs WHERE run=? AND status IN ('running','interrupted')")
    .get(run.id)
  const status = store.db.prepare('SELECT status,attempts FROM chat_runs WHERE id=?').get(run.id)
  // 若另一个请求已恢复，不覆盖其更晚的审查状态。
  if (!status || Number(status.attempts) !== attempt || status.status !== initial.status) return
  store.db
    .prepare('UPDATE run_git_reviews SET latest=?,status=?,pending_jobs=? WHERE run=?')
    .run(JSON.stringify(attributed), String(status.status), pending ? 1 : 0, run.id)
}
export function gitReviewCount(store: AppStore, session: string) {
  return Number(
    store.db
      .prepare(`SELECT count(*) AS n FROM run_git_reviews g JOIN chat_runs r ON r.id=g.run
    WHERE r.session=? AND (json_extract(g.baseline,'$.state')!='unavailable' OR json_extract(g.latest,'$.state')!='unavailable')`)
      .get(session)?.n ?? 0
  )
}
export function gitReview(store: AppStore, session: string, run?: string) {
  store.session(session)
  const reviews = store.db
    .prepare(`SELECT g.run,r.status FROM run_git_reviews g JOIN chat_runs r ON r.id=g.run
    WHERE r.session=? ORDER BY r.rowid DESC LIMIT 20`)
    .all(session)
    .map((row) => ({ run: String(row.run), status: String(row.status) }))
  const selected = run ?? reviews[0]?.run
  const row = selected
    ? store.db
        .prepare(`SELECT g.*,r.status AS run_status FROM run_git_reviews g JOIN chat_runs r ON r.id=g.run
    WHERE r.session=? AND g.run=?`)
        .get(session, selected)
    : undefined
  const review: GitReview | undefined = row
    ? {
        run: String(row.run),
        baseline: parse(row.baseline),
        ...(row.latest ? { latest: parse(row.latest) } : {}),
        status: String(row.run_status),
        pendingJobs: !!row.pending_jobs,
      }
    : undefined
  return { reviews, review }
}
