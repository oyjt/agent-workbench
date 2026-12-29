import { createHash } from 'node:crypto'
import type { VerificationCondition } from '@agent-workbench/protocol/run'
import { inputHash, type AppStore, type ChatRun } from '../storage/index.ts'
import { readArtifactDownload } from '../storage/artifacts.ts'
import { permission, registeredPermission } from '../policy/index.ts'
import type { Environment } from './chat.ts'
import { readDocument } from './document-reader.ts'
import { commandResultSchema } from '../storage/project-tests.ts'
import { testGitFingerprint } from '../workspace/project-tests.ts'

type Result = { status: 'passed' | 'failed' | 'blocked'; evidence: string }
const result = (pass: boolean, evidence: string): Result => ({
  status: pass ? 'passed' : 'failed',
  evidence,
})
const blocked = (evidence: string): Result => ({ status: 'blocked', evidence })
const sha = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex')

/** 验收只读取已授权资源和同一 Run 的真实账本，不调用命令或外部工具。 */
export async function evaluateCondition(
  store: AppStore,
  run: ChatRun,
  env: Environment,
  condition: VerificationCondition,
  allowed?: readonly string[],
  signal?: AbortSignal
): Promise<Result> {
  const permits = (name: string) => !allowed || allowed.includes(name)
  signal?.throwIfAborted()
  if ('path' in condition) {
    if (
      !env.verificationWorkspace ||
      !permits('read_file') ||
      permission('read_file', env.tools, env.policy, { path: condition.path }) !== 'allow'
    )
      return blocked('文件读取工具或路径未明确允许')
    try {
      const file = await env.verificationWorkspace.read(condition.path)
      if (condition.kind === 'file_exists') return result(true, `真实文件 SHA-256 ${file.sha256}`)
      if (condition.kind === 'file_contains')
        return result(
          file.text.includes(condition.text),
          `真实文件 SHA-256 ${file.sha256}；内容匹配检查`
        )
      const applied = store
        .fileChanges(run.session)
        .some(
          (change) =>
            change.run === run.id &&
            change.status === 'applied' &&
            change.proposal?.path === condition.path &&
            change.proposal.afterSha === file.sha256
        )
      return result(
        applied && file.sha256 === condition.sha256,
        `真实文件 SHA-256 ${file.sha256}；本次 Run 已应用版本：${applied ? '匹配' : '未匹配'}`
      )
    } catch (e) {
      return e instanceof Error && e.message === '工作区目标不存在'
        ? result(false, '未找到可读取的目标文件')
        : blocked('文件不可安全读取或验证')
    }
  }
  if (condition.kind === 'command_exit' || condition.kind === 'test_passed') {
    if (
      !env.verificationWorkspace ||
      !Object.hasOwn(env.verificationWorkspace.commands, condition.name) ||
      !permits('project_command') ||
      permission('project_command', env.tools, env.policy, { name: condition.name }) === 'deny'
    )
      return blocked('命令未登记或权限禁止')
    const row = store.db
      .prepare(
        "SELECT call_id,status,output FROM effects WHERE run=? AND tool='project_command' AND input_hash=? ORDER BY rowid DESC LIMIT 1"
      )
      .get(run.id, inputHash('project_command', { name: condition.name }))
    if (!row || row.status !== 'done') return blocked('无本次 Run 的确定命令执行记录')
    const parsed = commandResultSchema.safeParse(JSON.parse(String(row.output)))
    if (!parsed.success || parsed.data.truncated) return blocked('执行记录无效或输出截断')
    const expected = condition.kind === 'test_passed' ? 0 : condition.exitCode
    if (condition.kind === 'test_passed' && parsed.data.exitCode === expected) {
      // 后续已知工作区写入或外部命令不能复用早先测试证据。
      const completed = store.db
        .prepare(
          "SELECT id FROM run_events WHERE run=? AND type='tool.completed' AND json_extract(data,'$.callId')=? ORDER BY id DESC LIMIT 1"
        )
        .get(run.id, row.call_id)
      const later =
        completed &&
        store.db
          .prepare(`
        SELECT 1 FROM run_events re JOIN effects e ON e.run=re.run AND e.call_id=json_extract(re.data,'$.callId')
        WHERE re.run=? AND re.id>? AND re.type='tool.claimed'
        AND e.tool NOT IN ('artifact_create','artifact_update','artifact_generate_document')
        LIMIT 1
      `)
          .get(run.id, completed.id)
      if (!completed || later) return blocked('测试执行之后存在可能的工作区变更，须重新运行测试')
      const counts = parsed.data.projectTest?.reportedCounts
      if (counts && (counts.failed > 0 || counts.passed === 0))
        return blocked('测试退出成功但输出未报告通过的测试或报告失败，须人工核实')
      const git = parsed.data.projectTest?.git
      if (git?.state === 'changed') return blocked('测试执行期间 Git 快照发生变化，须重新运行测试')
      if (git?.after) {
        const current = await testGitFingerprint(env.verificationWorkspace, signal)
        if (current !== git.after) return blocked('Git 快照已变化或无法确认，须重新运行测试')
      }
      if (!git?.after)
        return result(
          true,
          `真实调用 ${row.call_id} 退出码 0；未取得完整 Git 快照，不能证明全部源文件未变更`
        )
    }
    return result(
      parsed.data.exitCode === expected,
      `真实调用 ${row.call_id} 退出码 ${parsed.data.exitCode}（预期 ${expected}）`
    )
  }
  if (!permits('artifact_read') || registeredPermission('artifact_read', env.policy) !== 'allow')
    return blocked('产物读取权限未明确允许')
  try {
    const artifact = readArtifactDownload(store, run.session, condition.artifactId)
    if (
      artifact.version !== condition.version ||
      !artifact.name.toLowerCase().endsWith('.' + condition.format)
    )
      return result(false, '产物版本或扩展名不匹配')
    let text: string, digest: string
    if (artifact.mediaType) {
      const bytes = Buffer.from(artifact.bytes)
      digest = sha(bytes)
      text = await readDocument(bytes, artifact.mediaType)
    } else {
      if (['pdf', 'docx', 'xlsx'].includes(condition.format))
        return result(false, '预期二进制产物实际为文本')
      text = artifact.text
      digest = sha(text)
      if (condition.format === 'json') JSON.parse(text)
    }
    signal?.throwIfAborted()
    const pass =
      (!condition.sha256 || condition.sha256 === digest) &&
      (!condition.text || text.includes(condition.text))
    return result(pass, `真实产物 ${artifact.id} v${artifact.version}；SHA-256 ${digest}；内容检查`)
  } catch {
    return result(false, '产物不存在、内容或格式验证失败')
  }
}

/** 同一个 update_plan 工具链中执行校验，失败结果返回官方 SDK 的正常下一步。 */
export async function verifyConditions(
  store: AppStore,
  run: ChatRun,
  env: Environment,
  allowed?: readonly string[],
  signal?: AbortSignal,
  only?: readonly string[],
  final = false,
  observe?: (running: boolean) => void
) {
  const items = store.verification(run.id).items
  for (const item of items) {
    if ((only && !only.includes(item.condition.id)) || (final && item.status === 'skipped'))
      continue
    signal?.throwIfAborted()
    if (!store.beginVerification(run.id, item.condition.id, final)) continue
    observe?.(true)
    try {
      const checked = await evaluateCondition(store, run, env, item.condition, allowed, signal)
      signal?.throwIfAborted()
      store.finishVerification(run.id, item.condition.id, checked.status, checked.evidence)
    } finally {
      observe?.(false)
    }
  }
  return store.verification(run.id)
}
