import { basename, isAbsolute, relative, sep } from 'node:path'
import { createHash } from 'node:crypto'
import type { GitSnapshot } from '@agent-workbench/protocol/git'
import type { ProjectTestResult } from '@agent-workbench/protocol/run'
import type { Workspace } from './index.ts'
import { registeredPermission, commandPermission } from '../policy/index.ts'

const scriptName = /^(?:test(?::[a-zA-Z0-9_-]+)*|typecheck|check|lint|build)$/
function mapping(argv: readonly string[]) {
  const binary = basename(argv[0] ?? '').replace(/\.cmd$/i, '')
  if (!['npm', 'pnpm', 'yarn'].includes(binary)) return
  if (argv.length === 2 && argv[1] === 'test') return 'test'
  if (argv.length === 3 && argv[1] === 'run' && scriptName.test(argv[2])) return argv[2]
}

/** 只读实际 package.json；脚本正文不返回、不执行、不会生成新 argv。 */
export async function discoverProjectTests(workspace: Workspace) {
  const commands = Object.entries(workspace.commands)
    .filter(
      ([name]) =>
        commandPermission(workspace.policy, name) !== 'deny' &&
        registeredPermission('project_command', workspace.policy, { name }) !== 'deny'
    )
    .map(([name, argv]) => ({ name, candidate: mapping(argv) }))
  let frameworks: string[] = [],
    scripts: string[] = []
  if (
    workspace.canInspect('read_file') &&
    registeredPermission('read_file', workspace.policy, { path: 'package.json' }) === 'allow'
  ) {
    try {
      const value: unknown = JSON.parse((await workspace.read('package.json')).text)
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        const pkg = value as Record<string, unknown>
        const deps = new Set<string>()
        for (const key of ['dependencies', 'devDependencies']) {
          const obj = pkg[key]
          if (obj && typeof obj === 'object' && !Array.isArray(obj))
            for (const name of Object.keys(obj)) deps.add(name)
        }
        frameworks = ['Node.js']
        for (const [name, label] of [
          ['typescript', 'TypeScript'],
          ['react', 'React'],
          ['vue', 'Vue'],
          ['nuxt', 'Nuxt'],
        ])
          if (deps.has(name)) frameworks.push(label)
        if (pkg.scripts && typeof pkg.scripts === 'object' && !Array.isArray(pkg.scripts))
          scripts = Object.entries(pkg.scripts)
            .filter(([name, value]) => scriptName.test(name) && typeof value === 'string')
            .map(([name]) => name)
            .sort()
            .slice(0, 32)
      }
    } catch {
      /* 未读取、解析失败或不允许读取：不猜测项目类型。 */
    }
  }
  return {
    frameworks,
    scripts,
    commands: commands.map(({ name, candidate }) => ({
      name,
      ...(candidate && scripts.includes(candidate) ? { script: candidate } : {}),
    })),
  }
}

/** Git 仅限 C 已验证的有限状态，忽略时钟与展示差异。 */
export function gitFingerprint(snapshot: GitSnapshot): string | null {
  if (
    snapshot.state !== 'available' ||
    !snapshot.head ||
    snapshot.files.some((f) => f.sha256 === undefined || f.unmerged)
  )
    return null
  return createHash('sha256')
    .update(
      JSON.stringify([
        snapshot.head,
        snapshot.branch,
        [...snapshot.files]
          .sort((a, b) => a.path.localeCompare(b.path))
          .map((f) => [
            f.path,
            f.oldPath ?? null,
            f.index,
            f.worktree,
            f.headOid ?? null,
            f.indexOid ?? null,
            f.sha256,
          ]),
      ])
    )
    .digest('hex')
}
export async function testGitFingerprint(workspace: Workspace, signal?: AbortSignal) {
  if (
    !workspace.canInspect('git_status') ||
    !workspace.canInspect('read_file') ||
    registeredPermission('git_status', workspace.policy) !== 'allow' ||
    registeredPermission('read_file', workspace.policy) !== 'allow'
  )
    return null
  return gitFingerprint(await workspace.gitService.capture(signal))
}

/** 只关联可读取的项目文件；命令输出始终是非可信的诊断提示。 */
export async function projectDiagnostics(workspace: Workspace, text: string) {
  const diagnostics: NonNullable<ProjectTestResult['diagnostics']> = []
  if (!workspace.canInspect('read_file')) return diagnostics
  let candidates = 0
  for (const raw of text.split(/\r?\n/)) {
    // eslint-disable-next-line no-control-regex -- 去除实际 ANSI SGR 颜色控制符
    const line = raw.replace(/\x1b\[[0-9;]*m/g, '')
    const m =
      /^(.{1,512})\((\d{1,7}),(\d{1,7})\):\s*(?:error|warning)\s+(TS\d{1,6}):\s*(.{1,500})$/.exec(
        line
      )
    if (!m) continue
    if (++candidates > 100) break
    let path = m[1]
    if (path.startsWith('/workspace/')) path = path.slice('/workspace/'.length)
    else if (isAbsolute(path)) path = relative(workspace.root, path).split(sep).join('/')
    if (registeredPermission('read_file', workspace.policy, { path }) !== 'allow') continue
    try {
      await workspace.read(path)
    } catch {
      continue
    }
    const [row, column] = [Number(m[2]), Number(m[3])]
    if (row < 1 || column < 1) continue
    // 诊断正文来自脱敏 stdout/stderr，不能作为独立事实通过验收。
    diagnostics.push({ path, line: row, column, code: m[4], message: m[5] })
    if (diagnostics.length >= 20) break
  }
  return diagnostics
}

/** 仅完整、唯一且自洽的 Node TAP 汇总；属于命令 stdout 自报数据。 */
export function reportedTestCounts(stdout: string, truncated: boolean) {
  if (truncated || !/^TAP version 13\r?$/m.test(stdout)) return
  const counts: Record<string, number> = {}
  for (const m of stdout.matchAll(/^# (tests|pass|fail|skipped|todo) (\d{1,9})\r?$/gm)) {
    if (Object.hasOwn(counts, m[1])) return
    counts[m[1]] = Number(m[2])
  }
  const { tests, pass, fail, skipped, todo } = counts
  if (
    [tests, pass, fail, skipped, todo].some((n) => n === undefined) ||
    tests !== pass + fail + skipped + todo
  )
    return
  return { tests, passed: pass, failed: fail, skipped, todo }
}
