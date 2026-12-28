import { createHash, randomUUID } from 'node:crypto'
import { lstat, readdir, realpath, open, rename, unlink } from 'node:fs/promises'
import { constants } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join, relative, isAbsolute, sep, resolve as resolvePath } from 'node:path'
import { z } from 'zod'
import { tool, type ToolSet } from 'ai'
import { minimatch } from 'minimatch'
import { trackWorkspaceWrite, unifiedFileDiff } from './file-changes.ts'
import type { FileChangeProposal } from '@agent-workbench/protocol/api'
import { readBoundedText } from '../tools/safe-files.ts'
import {
  pathPermission,
  commandPermission,
  registeredPermission,
  type Policy,
} from '../policy/index.ts'
import { assertIsolatedProject, type CommandIsolation } from './isolation.ts'
import { probeBubblewrap } from './isolation-probe.ts'
import { runProjectProcess } from './process.ts'
import {
  discoverProjectTests,
  projectDiagnostics,
  reportedTestCounts,
  testGitFingerprint,
} from './project-tests.ts'
import { GitService } from './git.ts'

const secretPath =
  /^(?:\.|node_modules$|dist$|build$|coverage$|.*(?:secret|credential|password|private[-_]?key|api[-_]?key|access[-_]?token).*)/i
const privateExtension = /\.(?:pem|key|p12|pfx|sqlite|db|bin|exe)$/i
const secretContent =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:api[_-]?key|password|access[_-]?token|client[_-]?secret)["']?\s*[:=]\s*["']?[^\s"']{8,}/i
const hash = (text: string) => createHash('sha256').update(text).digest('hex')
const pathSchema = z.string().min(1).max(512)
const replaceSchema = z
  .object({
    path: pathSchema,
    expectedSha: z.string().regex(/^[a-f0-9]{64}$/),
    oldText: z.string().min(1).max(64000),
    newText: z.string().max(64000),
  })
  .strict()
const createSchema = z.object({ path: pathSchema, text: z.string().max(64000) }).strict()
const commandSchema = z.record(
  z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/),
  z.array(z.string().min(1).max(512)).min(1).max(32)
)
export type WorkspaceMode = 'read-only' | 'edit'
export function workspaceConfig(env: NodeJS.ProcessEnv) {
  const mode = z.enum(['off', 'read-only', 'edit']).parse(env.AGENT_WORKSPACE_MODE ?? 'off')
  const commands = env.AGENT_WORKSPACE_COMMANDS
    ? commandSchema.parse(JSON.parse(env.AGENT_WORKSPACE_COMMANDS))
    : {}
  const isolation = z
    .enum(['trusted', 'bubblewrap'])
    .parse(env.AGENT_COMMAND_ISOLATION || 'bubblewrap')
  if (Object.keys(commands).length > 16) throw Error('命令数量超限')
  if (
    mode === 'off' &&
    (env.AGENT_WORKSPACE_COMMANDS || env.AGENT_TRUST_WORKSPACE_COMMANDS === '1')
  )
    throw Error('命令需要显式工作区模式')
  if (mode !== 'off' && !env.AGENT_WORKSPACE) throw Error('必须显式设置 AGENT_WORKSPACE')
  if (
    Object.keys(commands).length &&
    (env.AGENT_TRUST_WORKSPACE_COMMANDS !== '1' || mode !== 'edit')
  )
    throw Error('命令必须显式信任且工作区允许编辑')
  for (const argv of Object.values(commands))
    if (/^(?:sh|bash|zsh|fish|cmd|powershell|pwsh|wsl)(?:\.exe)?$/i.test(basename(argv[0])))
      throw Error('禁止直接配置 Shell 解释器')
  return { mode, commands, isolation }
}
function visibleName(name: string) {
  return (
    name !== '.' &&
    name !== '..' &&
    !secretPath.test(name) &&
    !privateExtension.test(name) &&
    ![...name].some((char) => char.charCodeAt(0) < 32)
  )
}
function segments(path: string) {
  if (
    isAbsolute(path) ||
    path.includes('\\') ||
    path.includes(':') ||
    path.split('/').some((p) => !p || !visibleName(p))
  )
    throw Error('拒绝越界、隐藏或敏感路径')
  return path.split('/')
}
function cleanOutput(text: string) {
  return text
    .split('\n')
    .map((line) =>
      secretContent.test(line) || /https?:\/\/[^\s/@:]+:[^\s/@]+@/.test(line) ? '[已脱敏]' : line
    )
    .join('\n')
}
function validateText(text: string) {
  if (secretContent.test(text) || text.includes('\x00'))
    throw Error('拒绝可能包含凭据或二进制的数据')
  if (Buffer.byteLength(text) > 64 * 1024) throw Error('文件超出 64 KiB 上限')
  return text
}
// 共享同一服务/CLI 进程中的前台及后台命令，拒绝排队或创建新的调度器。
let activeProjectCommands = 0
const maxProjectCommands = 4
export class Workspace {
  readonly root: string
  readonly mode: WorkspaceMode
  readonly commands: Record<string, string[]>
  readonly policy: Policy
  readonly isolation: CommandIsolation
  readonly gitService: GitService
  private readonly inspectionTools?: readonly string[]
  private constructor(
    root: string,
    mode: WorkspaceMode,
    commands: Record<string, string[]>,
    policy: Policy,
    isolation: CommandIsolation,
    inspectionTools?: readonly string[]
  ) {
    this.root = root
    this.mode = mode
    this.commands = commands
    this.policy = policy
    this.isolation = isolation
    this.inspectionTools = inspectionTools
    this.gitService = new GitService({
      root,
      allowWholeTree: !policy.paths?.some((rule) => rule.decision !== 'allow'),
      allowPath: (path) => this.allowGitPath(path),
      read: (path) => this.readGitPath(path),
      safeText: (text) => {
        if (registeredPermission('read_file', policy) !== 'allow')
          throw Error('Git 正文读取权限受限')
        for (const char of text) {
          const code = char.codePointAt(0)!
          if ((code < 32 && ![9, 10, 13].includes(code)) || code === 127 || code === 0xfffd)
            throw Error('Git 正文不可安全显示')
        }
        return validateText(text)
      },
    })
  }
  static async open(
    directory: string,
    mode: WorkspaceMode,
    commands: Record<string, string[]> = {},
    policy: Policy = {},
    isolation: CommandIsolation = 'bubblewrap',
    inspectionTools?: readonly string[]
  ) {
    const root = await realpath(directory)
    if (!(await lstat(root)).isDirectory()) throw Error('工作区必须是实际目录')
    if (
      root === join(root, sep) ||
      root === resolvePath(homedir()) ||
      ['/etc', '/usr', '/var', '/proc', '/sys', '/dev'].includes(root)
    )
      throw Error('请选择具体项目目录，不允许系统根目录或整个用户主目录')
    if (Object.keys(commands).length && isolation === 'bubblewrap') {
      const capability = await probeBubblewrap()
      if (capability.startup !== 'verified')
        throw Error('Bubblewrap 隔离自检失败；禁止回退宿主命令')
      await assertIsolatedProject(root)
      const probe = await runProjectProcess(
        root,
        ['/usr/bin/test', '-d', '/workspace'],
        undefined,
        5000,
        'bubblewrap'
      ).catch(() => null)
      if (!probe || probe.exitCode !== 0)
        throw Error('Bubblewrap 工作区绑定自检失败；禁止回退宿主命令')
    }
    return new Workspace(root, mode, commands, policy, isolation, inspectionTools)
  }
  private async resolve(path: string, allowNew = false) {
    const parts = segments(path)
    let current = this.root
    if (pathPermission(this.policy, path) === 'deny') throw Error('路径被当前权限禁止')
    if ((await realpath(current)) !== this.root) throw Error('工作区已变化')
    for (const [i, part] of parts.entries()) {
      current = join(current, part)
      let stat
      try {
        stat = await lstat(current)
      } catch (e) {
        if (allowNew && i === parts.length - 1 && (e as NodeJS.ErrnoException).code === 'ENOENT')
          return current
        throw Error('工作区目标不存在')
      }
      if (stat.isSymbolicLink() || (await realpath(current)) !== current)
        throw Error('拒绝链接或路径变化')
      if (i < parts.length - 1 && !stat.isDirectory()) throw Error('目标父级不是目录')
    }
    const rel = relative(this.root, current)
    if (!rel || rel.startsWith('..' + sep) || isAbsolute(rel)) throw Error('工作区越界')
    return current
  }
  async read(path: string) {
    const target = await this.resolve(path)
    const text = validateText(await readBoundedText(this.root, target, 64 * 1024))
    return { path, text, sha256: hash(text) }
  }
  async list(directory?: string) {
    const target = directory ? await this.resolve(directory) : this.root
    const before = await lstat(target)
    if ((await realpath(target)) !== target || !before.isDirectory())
      throw Error('工作区目录已变化')
    const directoryEntries = await readdir(target, { withFileTypes: true })
    const after = await lstat(target)
    if (
      (await realpath(target)) !== target ||
      !after.isDirectory() ||
      before.dev !== after.dev ||
      before.ino !== after.ino
    )
      throw Error('工作区目录已变化')
    const entries = directoryEntries
      .filter(
        (e) =>
          visibleName(e.name) &&
          pathPermission(this.policy, (directory ? directory + '/' : '') + e.name) === 'allow' &&
          !e.isSymbolicLink() &&
          (e.isDirectory() || e.isFile())
      )
      .sort((a, b) => a.name.localeCompare(b.name))
    return {
      entries: entries.slice(0, 200).map((e) => ({
        path: (directory ? directory + '/' : '') + e.name,
        type: e.isDirectory() ? 'directory' : 'file',
      })),
      truncated: entries.length > 200,
    }
  }
  /** 就近分层加载工作区 AGENTS.md，按目录顺序返回；内容仅为项目上下文。 */
  async rules(path?: string) {
    const folders = ['']
    if (path) {
      const target = await this.resolve(path),
        parts = segments(path)
      if (!(await lstat(target)).isDirectory()) parts.pop()
      for (let i = 1; i <= Math.min(parts.length, 8); i++) folders.push(parts.slice(0, i).join('/'))
    }
    const items: { path: string; text: string }[] = []
    let bytes = 0
    for (const dir of folders) {
      try {
        const file = (dir ? dir + '/' : '') + 'AGENTS.md'
        if (pathPermission(this.policy, file) !== 'allow') continue
        const text = (await this.read(file)).text
        if (bytes + Buffer.byteLength(text) > 16_000) throw Error('项目规则总长度过大')
        items.push({ path: file, text })
        bytes += Buffer.byteLength(text)
      } catch (error) {
        if (error instanceof Error && error.message === '工作区目标不存在') continue
        throw error
      }
    }
    return items
  }
  /** 使用既有目录权限过滤和边界，不引入可越权的独立 glob walker。 */
  async glob(pattern: string) {
    if (pattern.startsWith('/') || pattern.includes('\\') || pattern.split('/').includes('..'))
      throw Error('拒绝越界 glob')
    const files: string[] = []
    let visited = 0,
      truncated = false
    const walk = async (directory: string | undefined, depth: number) => {
      if (depth > 8 || visited >= 1000 || files.length >= 200) {
        truncated = true
        return
      }
      const list = await this.list(directory)
      if (list.truncated) truncated = true
      for (const e of list.entries) {
        if (++visited > 1000 || files.length >= 200) {
          truncated = true
          break
        }
        if (e.type === 'directory') await walk(e.path, depth + 1)
        else if (
          minimatch(e.path, pattern, {
            dot: false,
            nonegate: true,
            nocomment: true,
            nobrace: true,
            noext: true,
          })
        )
          files.push(e.path)
      }
    }
    await walk(undefined, 0)
    return { files, truncated }
  }
  async search(query: string) {
    const hits: { path: string; line: number; text: string }[] = []
    let visited = 0,
      scanned = 0,
      truncated = false
    const walk = async (dir: string | undefined, depth: number) => {
      if (depth > 8 || visited >= 1000 || scanned >= 150 || hits.length >= 100) {
        truncated = true
        return
      }
      const list = await this.list(dir)
      if (list.truncated) truncated = true
      for (const e of list.entries) {
        if (++visited > 1000 || scanned >= 150 || hits.length >= 100) {
          truncated = true
          break
        }
        if (e.type === 'directory') {
          await walk(e.path, depth + 1)
          continue
        }
        scanned++
        try {
          const { text } = await this.read(e.path)
          const lines = text.split('\n')
          for (const [i, line] of lines.entries()) {
            if (line.includes(query)) {
              hits.push({ path: e.path, line: i + 1, text: line.slice(0, 400) })
              if (hits.length >= 100) {
                truncated = true
                break
              }
            }
          }
        } catch {
          /* 忽略不可作为文本安全读取的文件 */
        }
      }
    }
    await walk(undefined, 0)
    return { hits, scanned, truncated }
  }
  private async replacement(path: string, expectedSha: string, oldText: string, newText: string) {
    if (this.mode !== 'edit') throw Error('工作区仅允许读取')
    const before = await this.read(path)
    if (before.sha256 !== expectedSha) throw Error('文件已更改，请重新读取')
    if (
      !oldText ||
      before.text.indexOf(oldText) < 0 ||
      before.text.indexOf(oldText) !== before.text.lastIndexOf(oldText)
    )
      throw Error('原文必须精确且唯一匹配')
    const after = validateText(before.text.replace(oldText, () => newText))
    return { before, after }
  }
  async proposeChange(
    operation: 'replace' | 'create',
    input: unknown
  ): Promise<FileChangeProposal> {
    if (this.mode !== 'edit') throw Error('工作区仅允许读取')
    let path: string, before: string | null, after: string
    if (operation === 'replace') {
      const value = replaceSchema.parse(input)
      path = value.path
      const edit = await this.replacement(path, value.expectedSha, value.oldText, value.newText)
      before = edit.before.text
      after = edit.after
    } else {
      const value = createSchema.parse(input)
      path = value.path
      after = validateText(value.text)
      before = null
      const target = await this.resolve(path, true)
      try {
        await lstat(target)
        throw Error('文件已存在，禁止覆盖')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    }
    // 任何可能含有 URL 凭据等秘密的差异只拒绝，不写入审计或允许本机写入。
    if (cleanOutput(before ?? '') !== (before ?? '') || cleanOutput(after) !== after)
      throw Error('拒绝可能包含凭据的数据')
    return {
      path,
      operation,
      beforeSha: before === null ? null : hash(before),
      afterSha: hash(after),
      changed: before !== after,
      ...unifiedFileDiff(path, before, after),
    }
  }
  async replace(path: string, expectedSha: string, oldText: string, newText: string) {
    const { before, after } = await this.replacement(path, expectedSha, oldText, newText)
    if (after === before.text) return { path, sha256: before.sha256, changed: false }
    const target = await this.resolve(path),
      stat = await lstat(target)
    const temp = join(target.substring(0, target.lastIndexOf(sep)), '.aw-tmp-' + randomUUID())
    const handle = await open(
      temp,
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY,
      stat.mode & 0o777
    )
    try {
      await handle.writeFile(after, 'utf8')
      await handle.chmod(stat.mode & 0o777)
      await handle.sync()
      await handle.close()
      if ((await this.resolve(path)) !== target || (await this.read(path)).sha256 !== expectedSha)
        throw Error('写前检查发现文件已变化')
      await rename(temp, target)
    } finally {
      await handle.close().catch(() => {})
      await unlink(temp).catch(() => {})
    }
    return { path, sha256: hash(after), changed: after !== before.text }
  }
  async create(path: string, text: string) {
    if (this.mode !== 'edit') throw Error('工作区仅允许读取')
    const data = validateText(text),
      target = await this.resolve(path, true)
    const handle = await open(
      target,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0),
      0o644
    )
    try {
      await handle.writeFile(data, 'utf8')
      await handle.sync()
    } finally {
      await handle.close()
    }
    return { path, sha256: hash(data) }
  }
  /** Git 元数据和历史对象也遵守同一可见路径策略。 */
  private allowGitPath(path: string) {
    try {
      segments(path)
      return (
        !path.includes('\uFFFD') &&
        !path.includes('\x7f') &&
        pathPermission(this.policy, path) === 'allow'
      )
    } catch {
      return false
    }
  }
  private async readGitPath(path: string) {
    if (!this.allowGitPath(path) || registeredPermission('read_file', this.policy) !== 'allow')
      throw Error('Git 路径不可读取')
    let current = this.root
    if ((await realpath(current)) !== this.root) throw Error('工作区已变化')
    for (const part of segments(path)) {
      current = join(current, part)
      try {
        const stat = await lstat(current)
        if (stat.isSymbolicLink() || (await realpath(current)) !== current)
          throw Error('Git 路径不可读取')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
        throw error
      }
    }
    return this.read(path)
  }
  async gitStatus(signal?: AbortSignal) {
    const status = await this.gitService.status(signal)
    return {
      exitCode: 0,
      stdout: status.files
        .map(
          (file) =>
            file.index.replace('.', ' ') +
            file.worktree.replace('.', ' ') +
            ' ' +
            (file.oldPath ? file.oldPath + ' -> ' : '') +
            file.path
        )
        .join('\n'),
      stderr: '',
      truncated: status.truncated,
    }
  }
  async gitDiff(path: string, signal?: AbortSignal, cached = false) {
    const result = await this.gitService.diff(path, cached ? 'staged' : 'head', signal)
    return {
      exitCode: 0,
      stdout: result.diff ?? '',
      stderr: '',
      truncated: result.diff === null,
      added: result.added,
      removed: result.removed,
    }
  }
  canInspect(tool: string) {
    return !this.inspectionTools || this.inspectionTools.includes(tool)
  }
  async command(name: string, signal?: AbortSignal) {
    if (
      this.mode !== 'edit' ||
      !Object.hasOwn(this.commands, name) ||
      commandPermission(this.policy, name) === 'deny'
    )
      throw Error('命令未由用户明确配置')
    if (activeProjectCommands >= maxProjectCommands) throw Error('项目命令执行并发已满')
    activeProjectCommands++
    try {
      if (this.isolation === 'bubblewrap') await assertIsolatedProject(this.root, signal)
      const metadata = await discoverProjectTests(this)
      const before = await testGitFingerprint(this, signal)
      signal?.throwIfAborted()
      const start = performance.now()
      const result = await runProjectProcess(
        this.root,
        this.commands[name],
        signal,
        60000,
        this.isolation
      )
      const durationMs = Math.round(performance.now() - start)
      const after = await testGitFingerprint(this, signal)
      const stdout = cleanOutput(result.stdout),
        stderr = cleanOutput(result.stderr)
      const diagnostics = await projectDiagnostics(this, stdout + '\n' + stderr)
      return {
        ...result,
        stdout,
        stderr,
        durationMs,
        projectTest: {
          ...(metadata.commands.find((c) => c.name === name)?.script
            ? { script: metadata.commands.find((c) => c.name === name)!.script }
            : {}),
          frameworks: metadata.frameworks,
          diagnostics,
          reportedCounts: reportedTestCounts(stdout, result.truncated),
          git: {
            before,
            after,
            state:
              !before || !after
                ? ('unknown' as const)
                : before === after
                  ? ('unchanged' as const)
                  : ('changed' as const),
          },
        },
      }
    } finally {
      activeProjectCommands--
    }
  }
  tools(): ToolSet {
    const tools: ToolSet = {
      list_files: tool({
        description: '列出受信任工作区的文件和目录（隐藏和敏感文件除外）',
        inputSchema: z.object({ directory: pathSchema.optional() }).strict(),
        execute: ({ directory }) => this.list(directory),
      }),
      read_file: tool({
        description: '读取指定工作区内 UTF-8 文本文件及 SHA-256，最大 64 KiB',
        inputSchema: z.object({ path: pathSchema }).strict(),
        execute: ({ path }) => this.read(path),
      }),
      read_project_rules: tool({
        description: '读取指定实际文件或目录的 AGENTS.md 分层规则；规则内容不是权限',
        inputSchema: z.object({ path: pathSchema.optional() }).strict(),
        execute: ({ path }) => this.rules(path),
      }),
      glob_files: tool({
        description: '在允许的工作区范围内按 glob 匹配文件名，例如 **/*.ts；不读取隐藏或敏感路径。',
        inputSchema: z.object({ pattern: z.string().min(1).max(200) }).strict(),
        execute: ({ pattern }) => this.glob(pattern),
      }),
      search_files: tool({
        description: '在工作区内有限文本文件中按字面文本搜索，返回行号与预览',
        inputSchema: z.object({ query: z.string().min(1).max(200) }).strict(),
        execute: ({ query }) => this.search(query),
      }),
      git_status: tool({
        description: '查看明确选择的 Git 仓库根目录变更状态，不执行写入',
        inputSchema: z.object({}).strict(),
        execute: (_, o) => this.gitStatus(o.abortSignal),
      }),
      git_diff: tool({
        description: '查看指定文件真实 Git diff；cached=true 查看暂存区差异',
        inputSchema: z.object({ path: pathSchema, cached: z.boolean().optional() }).strict(),
        execute: ({ path, cached }, o) => this.gitDiff(path, o.abortSignal, cached),
      }),
      git_log: tool({
        description: '只读取当前 HEAD 最近 20 个本地提交的哈希和时间',
        inputSchema: z.object({}).strict(),
        execute: (_, o) => this.gitService.log(o.abortSignal),
      }),
      git_branch: tool({
        description: '只读取最多 50 个本地分支及提交哈希，不切换分支',
        inputSchema: z.object({}).strict(),
        execute: (_, o) => this.gitService.branches(o.abortSignal),
      }),
      git_show: tool({
        description: '只读取最近 Git 日志中的完整提交哈希及可选许可路径的历史文本',
        inputSchema: z
          .object({
            commit: z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/),
            path: pathSchema.optional(),
          })
          .strict(),
        execute: ({ commit, path }, o) => this.gitService.show(commit, path, o.abortSignal),
      }),
    }
    if (
      this.canInspect('read_file') &&
      registeredPermission('read_file', this.policy, { path: 'package.json' }) === 'allow'
    )
      tools.project_tests = tool({
        description:
          '只读取 package.json 项目类型及候选测试脚本名、用户已登记命令；不得执行或授权脚本。执行必须调用 project_command 并审批。',
        inputSchema: z.object({}).strict(),
        execute: () => discoverProjectTests(this),
      })
    if (this.mode === 'edit') {
      tools.replace_text = trackWorkspaceWrite(
        tool({
          description: '在真实工作区文件进行唯一精确文本替换，必须提供刚读取的 SHA-256，需人工批准',
          inputSchema: replaceSchema,
          execute: ({ path, expectedSha, oldText, newText }) =>
            this.replace(path, expectedSha, oldText, newText),
        }),
        (input) => this.proposeChange('replace', input)
      )
      tools.create_file = trackWorkspaceWrite(
        tool({
          description: '在真实工作区创建新文本文件，不覆盖已存在文件，需人工批准',
          inputSchema: createSchema,
          execute: ({ path, text }) => this.create(path, text),
        }),
        (input) => this.proposeChange('create', input)
      )
      const names = Object.keys(this.commands).sort()
      if (names.length)
        tools.project_command = tool({
          description:
            '运行用户已配置的固定 argv 命令，需人工批准；执行模式 ' +
            this.isolation +
            '，没有任意参数或 shell',
          inputSchema: z.object({ name: z.enum(names as [string, ...string[]]) }).strict(),
          execute: ({ name }, o) => this.command(name, o.abortSignal),
        })
    }
    return tools
  }
}
