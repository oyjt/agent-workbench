import { createHash } from 'node:crypto'
import { lstat, realpath, readdir } from 'node:fs/promises'
import { join, parse } from 'node:path'
import { readBoundedText } from '../tools/safe-files.ts'
import { runProjectProcess } from './process.ts'
import { unifiedFileDiff } from './file-changes.ts'
import type {
  GitDiff,
  GitFileStatus,
  GitReviewFile,
  GitSnapshot,
  GitStatus,
} from '@agent-workbench/protocol/git'

const oid = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/
const nullOid = /^0+$/
const fileMode = /^(?:100644|100755)$/
const maxFiles = 40
const maxDiffBytes = 192 * 1024
const hash = (text: string) => createHash('sha256').update(text).digest('hex')
const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT'
const safeRef = (value: string) =>
  /^[\p{L}\p{N}._/-]{1,160}$/u.test(value) &&
  !/(?:secret|credential|password|private[-_]?key|api[-_]?key|access[-_]?token)/i.test(value)
type GitWorkspace = {
  root: string
  allowPath(path: string): boolean
  allowWholeTree: boolean
  read(path: string): Promise<{ text: string; sha256: string } | null>
  safeText(text: string): string
}
type GitEntry = { mode: string; oid: string }
const unavailable = (): GitSnapshot => ({
  observedAt: Date.now(),
  state: 'unavailable',
  head: null,
  branch: null,
  files: [],
})

/** 仅原生、有限、只读 Git 操作。拒绝无法核实的仓库元数据和外部执行配置。 */
export class GitService {
  private readonly workspace: GitWorkspace
  constructor(workspace: GitWorkspace) {
    this.workspace = workspace
  }
  private get root() {
    return this.workspace.root
  }

  private async metadata() {
    const base = join(this.root, '.git')
    if (
      (await realpath(this.root)) !== this.root ||
      !(await lstat(base)).isDirectory() ||
      (await realpath(base)) !== base
    )
      throw Error('只支持明确选择的普通 Git 仓库根目录')
    // Gitfile、worktree/alternates/外部对象目录不在本轮受信任边界。
    for (const path of [
      'commondir',
      'objects/info/alternates',
      'objects/info/http-alternates',
      'config.worktree',
    ]) {
      try {
        await lstat(join(base, path))
        throw Error('不支持外部 Git 元数据')
      } catch (e) {
        if (!missing(e)) throw e
      }
    }
    for (const path of ['objects', 'objects/info', 'refs']) {
      const target = join(base, path)
      if (!(await lstat(target)).isDirectory() || (await realpath(target)) !== target)
        throw Error('Git 元数据不可核实')
    }
    for (const path of ['HEAD', 'index', 'packed-refs']) {
      const target = join(base, path)
      try {
        const stat = await lstat(target)
        if (!stat.isFile() || stat.nlink !== 1 || (await realpath(target)) !== target)
          throw Error('Git 元数据不可核实')
      } catch (e) {
        if (path === 'HEAD' || !missing(e)) throw e
      }
    }
    return await readBoundedText(this.root, join(base, 'config'), 64 * 1024)
  }

  private async auditMetadataTree(signal?: AbortSignal) {
    const deadline = Date.now() + 6000
    const queue = ['objects', 'refs', 'info'].map((path) => join(this.root, '.git', path))
    let count = 0
    while (queue.length) {
      signal?.throwIfAborted()
      if (Date.now() > deadline) throw Error('Git 元数据扫描超时')
      const path = queue.shift()!
      let stat
      try {
        stat = await lstat(path)
      } catch (e) {
        if (missing(e)) continue
        throw e
      }
      if (++count > 12000 || stat.isSymbolicLink() || (await realpath(path)) !== path)
        throw Error('Git 元数据链接或扫描超限')
      if (stat.isDirectory()) {
        const entries = await readdir(path)
        if (count + queue.length + entries.length > 12000) throw Error('Git 元数据扫描超限')
        queue.push(...entries.map((name) => join(path, name)))
      } else if (!stat.isFile() || stat.nlink !== 1) throw Error('Git 元数据链接或类型不可核实')
    }
  }

  private async prepare(signal?: AbortSignal) {
    const config = await this.metadata()
    await this.auditMetadataTree(signal)
    // 官方 config 解析器只读指定文件，禁止 include；在文件系统根执行，不发现用户仓库。
    const result = await runProjectProcess(
      parse(this.root).root,
      [
        'git',
        'config',
        '--file',
        join(this.root, '.git/config'),
        '--no-includes',
        '--null',
        '--list',
      ],
      signal,
      5000
    )
    if (result.exitCode !== 0 || result.truncated || (await this.metadata()) !== config)
      throw Error('Git 配置无法核实')
    // 正向允许常见惰性元数据；任何未知驱动/外部配置（filter、include、partial clone 等）拒绝。
    for (const record of result.stdout.split('\0').filter(Boolean)) {
      const separator = record.indexOf('\n')
      if (separator < 0) throw Error('Git 配置无法核实')
      const key = record.slice(0, separator).toLowerCase()
      const value = record.slice(separator + 1)
      const inert =
        /^core\.(?:repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|autocrlf|eol|symlinks|safecrlf|abbrev|quotepath)$/i.test(
          key
        ) ||
        /^(?:remote\..+\.(?:url|fetch|pushurl)|branch\..+\.(?:remote|merge|rebase|pushremote)|user\.(?:name|email)|pull\.(?:rebase|ff)|push\.default|commit\.gpgsign|init\.defaultbranch|diff\.renames)$/.test(
          key
        ) ||
        (key === 'extensions.objectformat' && ['sha1', 'sha256'].includes(value))
      if (!inert || (key === 'core.bare' && value !== 'false'))
        throw Error('Git 含未核实的本地配置；安全拒绝')
    }
    return config
  }

  private async command(config: string, args: string[], signal?: AbortSignal) {
    if ((await this.metadata()) !== config) throw Error('Git 配置已变化')
    const result = await runProjectProcess(
      this.root,
      [
        'git',
        '--no-pager',
        '--no-optional-locks',
        '--literal-pathspecs',
        '--no-replace-objects',
        '-c',
        'core.fsmonitor=false',
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'submodule.recurse=false',
        '-c',
        'protocol.allow=never',
        '-c',
        'gc.auto=0',
        '--git-dir=' + join(this.root, '.git'),
        '--work-tree=' + this.root,
        '-C',
        this.root,
        ...args,
      ],
      signal,
      10000
    )
    if (
      (await this.metadata()) !== config ||
      result.exitCode !== 0 ||
      result.truncated ||
      result.stdout.includes('\uFFFD')
    )
      throw Error('Git 读取失败或数据超限')
    return result.stdout
  }

  private async statusWith(config: string, signal?: AbortSignal): Promise<GitStatus> {
    if (!this.workspace.allowWholeTree) throw Error('路径限制下禁止扫描整个 Git 工作区')
    const raw = await this.command(
      config,
      [
        'status',
        '--porcelain=v2',
        '-z',
        '--branch',
        '--untracked-files=all',
        '--ignore-submodules=all',
        '--renames',
      ],
      signal
    )
    const records = raw.split('\0')
    const files: GitFileStatus[] = []
    let head: string | null = null,
      branch: string | null = null,
      knownHead = false,
      truncated = false
    for (let i = 0; i < records.length; i++) {
      const line = records[i]
      if (!line) continue
      if (line.startsWith('# branch.oid ')) {
        const value = line.slice(13)
        if (value === '(initial)') knownHead = true
        else if (oid.test(value)) {
          head = value
          knownHead = true
        } else throw Error('Git HEAD 无法核实')
        continue
      }
      if (line.startsWith('# branch.head ')) {
        const value = line.slice(14)
        if (safeRef(value)) branch = value
        continue
      }
      if (line.startsWith('# ')) continue
      let file: GitFileStatus
      if (line.startsWith('? ')) {
        file = { path: line.slice(2), index: '?', worktree: '?' }
      } else if (line.startsWith('1 ') || line.startsWith('2 ')) {
        // v2 NUL：原路径独立记录；禁止按空格拆散文件名。
        const renamed = line.startsWith('2 ')
        const match = line.match(
          renamed
            ? /^2 ([.MADRCUT]{2}) S?[^ ]* ([0-7]{6}) ([0-7]{6}) [0-7]{6} ([a-f0-9]+) ([a-f0-9]+) [RC][0-9]+ (.+)$/s
            : /^1 ([.MADRCUT]{2}) S?[^ ]* ([0-7]{6}) ([0-7]{6}) [0-7]{6} ([a-f0-9]+) ([a-f0-9]+) (.+)$/s
        )
        if (!match || !oid.test(match[4]) || !oid.test(match[5]))
          throw Error('Git 状态格式不可核实')
        const oldPath = renamed ? records[++i] : undefined
        if (renamed && !oldPath) throw Error('Git 重命名状态不完整')
        file = {
          path: match[6],
          ...(oldPath ? { oldPath } : {}),
          index: match[1][0],
          worktree: match[1][1],
          headMode: match[2],
          indexMode: match[3],
          headOid: match[4],
          indexOid: match[5],
        }
      } else if (line.startsWith('u ')) {
        const match = line.match(
          /^u ([.MADRCUT]{2}) [^ ]+ [0-7]{6} [0-7]{6} [0-7]{6} [0-7]{6} [a-f0-9]+ [a-f0-9]+ [a-f0-9]+ (.+)$/s
        )
        if (!match) throw Error('Git 冲突状态无法核实')
        file = { path: match[2], index: match[1][0], worktree: match[1][1], unmerged: true }
        truncated = true
      } else {
        throw Error('Git 状态格式不可核实')
      }
      if (
        !this.workspace.allowPath(file.path) ||
        (file.oldPath && !this.workspace.allowPath(file.oldPath))
      ) {
        truncated = true
        continue
      }
      if (files.length >= maxFiles) {
        truncated = true
        continue
      }
      files.push(file)
    }
    if (!knownHead) throw Error('Git HEAD 无法核实')
    return { head, branch, files, truncated }
  }

  async status(signal?: AbortSignal) {
    return this.statusWith(await this.prepare(signal), signal)
  }
  private async blob(config: string, entry: GitEntry | undefined, signal?: AbortSignal) {
    if (!entry || nullOid.test(entry.oid)) return null
    if (!oid.test(entry.oid) || !fileMode.test(entry.mode)) throw Error('只预览普通文本 Git 对象')
    return this.workspace.safeText(
      await this.command(config, ['cat-file', 'blob', entry.oid], signal)
    )
  }
  private async treeEntry(
    config: string,
    commit: string,
    path: string,
    signal?: AbortSignal
  ): Promise<GitEntry | undefined> {
    if (!oid.test(commit) || !this.workspace.allowPath(path)) throw Error('Git 路径或版本不可读取')
    const result = await this.command(config, ['ls-tree', '-z', commit, '--', path], signal)
    if (!result) return
    const match = result.match(/^([0-7]{6}) blob ([a-f0-9]+)\t([^\0]+)\0$/s)
    if (!match || match[3] !== path) throw Error('Git 路径不是普通文件')
    return { mode: match[1], oid: match[2] }
  }
  private async indexEntry(
    config: string,
    path: string,
    signal?: AbortSignal
  ): Promise<GitEntry | undefined> {
    const result = await this.command(config, ['ls-files', '--stage', '-z', '--', path], signal)
    if (!result) return
    const match = result.match(/^([0-7]{6}) ([a-f0-9]+) 0\t([^\0]+)\0$/s)
    if (!match || match[3] !== path) throw Error('Git 暂存状态不可核实')
    return { mode: match[1], oid: match[2] }
  }
  private async head(config: string, signal?: AbortSignal) {
    // 不做宽路径扫描：只核对仓库当前 HEAD 或确实无提交的分支。
    try {
      const value = (await this.command(config, ['rev-parse', '--verify', 'HEAD'], signal)).trim()
      if (oid.test(value)) return value
    } catch {
      /* 无 HEAD 时用安全分支 refs 验证 */
    }
    const ref = (await this.command(config, ['symbolic-ref', '-q', 'HEAD'], signal)).trim()
    if (!ref.startsWith('refs/heads/') || !safeRef(ref)) throw Error('Git HEAD 无法核实')
    const refs = await this.command(config, ['for-each-ref', '--format=%(refname)', ref], signal)
    if (refs.split('\n').includes(ref)) throw Error('Git HEAD 无法核实')
    return null
  }
  async diff(
    path: string,
    kind: 'head' | 'staged' | 'worktree' = 'head',
    signal?: AbortSignal
  ): Promise<GitDiff> {
    if (!this.workspace.allowPath(path)) throw Error('Git 路径不可读取')
    const config = await this.prepare(signal)
    const head = await this.head(config, signal)
    const previous =
      kind === 'worktree'
        ? await this.indexEntry(config, path, signal)
        : head
          ? await this.treeEntry(config, head, path, signal)
          : undefined
    const before = await this.blob(config, previous, signal)
    const after =
      kind === 'staged'
        ? await this.blob(config, await this.indexEntry(config, path, signal), signal)
        : ((await this.workspace.read(path))?.text ?? null)
    if (after !== null) this.workspace.safeText(after)
    if (before === null && after === null) throw Error('Git 文件不存在或不可读取')
    return { path, ...unifiedFileDiff(path, before, after) }
  }
  async log(signal?: AbortSignal) {
    const config = await this.prepare(signal)
    const head = await this.head(config, signal)
    if (!head) return []
    const raw = await this.command(
      config,
      ['log', '--no-show-signature', '--format=%H%x00%ct', '-n', '20', head],
      signal
    )
    return raw
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [commit, seconds] = line.split('\0')
        if (!oid.test(commit) || !/^\d+$/.test(seconds)) throw Error('Git 日志无法核实')
        return { commit, created: Number(seconds) * 1000 }
      })
  }
  async branches(signal?: AbortSignal) {
    const config = await this.prepare(signal)
    const raw = await this.command(
      config,
      ['for-each-ref', '--count=50', '--format=%(refname:short)%00%(objectname)', 'refs/heads/'],
      signal
    )
    return raw
      .trim()
      .split('\n')
      .filter(Boolean)
      .flatMap((line) => {
        const [name, commit] = line.split('\0')
        return safeRef(name) && oid.test(commit) ? [{ name, commit }] : []
      })
  }
  async show(commit: string, path?: string, signal?: AbortSignal) {
    if (!oid.test(commit)) throw Error('仅接受日志中的完整提交哈希')
    const entry = (await this.log(signal)).find((item) => item.commit === commit)
    if (!entry) throw Error('仅接受最近本地日志中的提交')
    if (!path) return entry
    if (!this.workspace.allowPath(path)) throw Error('Git 路径不可读取')
    const config = await this.prepare(signal)
    const content = await this.blob(
      config,
      await this.treeEntry(config, commit, path, signal),
      signal
    )
    if (content === null) throw Error('指定版本文件不可读取')
    return { ...entry, path, content }
  }

  /** 捕获有限的真实 HEAD/index/worktree 事实；失败不伪造“干净”。 */
  async capture(
    signal?: AbortSignal,
    withDiff = false,
    extraPaths: readonly string[] = []
  ): Promise<GitSnapshot> {
    try {
      const active = AbortSignal.any([AbortSignal.timeout(12000), ...(signal ? [signal] : [])])
      const config = await this.prepare(active)
      const status = await this.statusWith(config, active)
      const files: GitReviewFile[] = []
      let partial = status.truncated,
        bytes = 0
      const extra: GitFileStatus[] = []
      for (const path of new Set(extraPaths)) {
        if (status.files.some((file) => file.path === path)) continue
        if (!this.workspace.allowPath(path) || status.files.length + extra.length >= maxFiles) {
          partial = true
          continue
        }
        try {
          const head = status.head
            ? await this.treeEntry(config, status.head, path, active)
            : undefined
          const index = await this.indexEntry(config, path, active)
          extra.push({
            path,
            index: '.',
            worktree: '.',
            headOid: head?.oid,
            headMode: head?.mode,
            indexOid: index?.oid,
            indexMode: index?.mode,
          })
        } catch {
          partial = true
        }
      }
      for (const file of [...status.files, ...extra]) {
        const row: GitReviewFile = { ...file }
        if (file.unmerged) {
          files.push(row)
          continue
        }
        try {
          const work = await this.workspace.read(file.path)
          if (work) this.workspace.safeText(work.text)
          row.sha256 = work?.sha256 ?? null
          const before = await this.blob(
            config,
            file.headOid ? { mode: file.headMode!, oid: file.headOid } : undefined,
            active
          )
          const staged = await this.blob(
            config,
            file.indexOid ? { mode: file.indexMode!, oid: file.indexOid } : undefined,
            active
          )
          row.headSha256 = before === null ? null : hash(before)
          if (withDiff) {
            if (file.index !== '.' && file.index !== '?')
              row.staged = { path: file.path, ...unifiedFileDiff(file.path, before, staged) }
            if (file.worktree !== '.')
              row.unstaged = {
                path: file.path,
                ...unifiedFileDiff(file.path, staged, work?.text ?? null),
              }
            for (const detail of [row.staged, row.unstaged])
              if (detail?.diff) {
                bytes += Buffer.byteLength(detail.diff)
                if (bytes > maxDiffBytes) {
                  detail.diff = null
                  partial = true
                }
              }
          }
        } catch {
          partial = true
        }
        files.push(row)
      }
      const after = await this.statusWith(config, active)
      if (JSON.stringify(after) !== JSON.stringify(status)) partial = true
      for (const row of files) {
        try {
          if (
            row.sha256 !== undefined &&
            ((await this.workspace.read(row.path))?.sha256 ?? null) !== row.sha256
          )
            partial = true
        } catch {
          partial = true
        }
      }
      return {
        observedAt: Date.now(),
        state: partial ? 'partial' : 'available',
        head: status.head,
        branch: status.branch,
        files,
      }
    } catch {
      return unavailable()
    }
  }
}
