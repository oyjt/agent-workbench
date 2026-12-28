/** 只读 Git 审查的有限真实快照；不等同外部副作用账本。 */
export type GitFileStatus = {
  path: string
  oldPath?: string
  unmerged?: boolean
  index: string
  worktree: string
  headOid?: string
  indexOid?: string
  headMode?: string
  indexMode?: string
}
export type GitStatus = {
  head: string | null
  branch: string | null
  files: GitFileStatus[]
  truncated: boolean
}
export type GitDiff = {
  path: string
  added: number | null
  removed: number | null
  diff: string | null
}
export type GitReviewFile = GitFileStatus & {
  sha256?: string | null
  headSha256?: string | null
  staged?: GitDiff
  unstaged?: GitDiff
  origin?: 'preexisting' | 'native' | 'mixed' | 'unattributed'
  previousIndex?: string
  previousWorktree?: string
}
export type GitSnapshot = {
  observedAt: number
  state: 'available' | 'partial' | 'unavailable'
  head: string | null
  branch: string | null
  files: GitReviewFile[]
}
export type GitReview = {
  run: string
  baseline: GitSnapshot
  latest?: GitSnapshot
  status: string
  pendingJobs: boolean
}
