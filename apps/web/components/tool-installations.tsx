import { useEffect, useRef, useState } from 'react'
import type {
  InstallationChange,
  InstallationEntry,
  InstallationState,
  SkillInstallPreview,
  SkillDiscovery,
  SkillRemote,
  SkillFile,
  McpRegistryPage,
  McpRegistryCandidate,
  McpInstallPreview,
  PluginInstallPreview,
  PluginSource,
} from '@agent-workbench/protocol/search'
import { api } from '../lib/api.ts'
import { Button } from './ui/button.tsx'
import { Checkbox } from './ui/checkbox.tsx'
import { Badge } from './ui/badge.tsx'
import { Input } from './ui/input.tsx'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select.tsx'
import { RefreshCw, FolderOpen, FileUp } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './ui/dialog.tsx'

const endpoint = '/api/tools/installations'
type Confirmation = {
  entry: InstallationEntry
  action: 'install' | 'uninstall' | 'update' | 'enable' | 'disable'
  revision: string
  content?: string
  token?: string
  previousDigest?: string
}

function status(entry: InstallationEntry) {
  if (entry.installed && entry.enabled === false)
    return entry.active ? '已暂存禁用 · 待重启' : '已禁用'
  if (entry.installed && entry.active) return '已纳入启动快照'
  if (entry.installed) return '已暂存 · 待重启'
  if (entry.active) return '已暂存卸载 · 当前快照仍保留'
  return '未安装'
}

function EntrySummary({ entry, compact = false }: { entry: InstallationEntry; compact?: boolean }) {
  return (
    <div className="min-w-0 space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <strong className="break-all">{entry.name}</strong>
        {compact && <Badge variant="outline">{entry.workspace ? '项目' : '全局'}</Badge>}
        {compact && entry.plugin && <Badge variant="secondary">{entry.plugin.version}</Badge>}
        {compact && entry.mcpRegistry && (
          <Badge variant="secondary">{entry.mcpRegistry.version}</Badge>
        )}
        {compact && entry.skillSource?.kind === 'skillhub' && (
          <Badge variant="secondary">{entry.skillSource.version}</Badge>
        )}
      </div>
      {entry.description && <p className="break-words text-xs">{entry.description}</p>}
      <p className="break-all text-xs text-muted-foreground">
        来源：{entry.source}
        {entry.transport && ' · ' + entry.transport}
        {entry.endpoint && ' · ' + entry.endpoint}
      </p>
      <Details compact={compact}>
        {entry.mcpRegistry && (
          <p className="break-all text-xs">
            Registry：{entry.mcpRegistry.name} · {entry.mcpRegistry.version} ·{' '}
            {entry.workspace ? '项目 ' + entry.workspace : '全局'}
          </p>
        )}
        {entry.skillSource?.kind === 'github' && (
          <p className="break-all text-xs">
            GitHub：{entry.skillSource.repository} · {entry.skillSource.commit} /{' '}
            {entry.skillSource.path || '仓库根目录'}
          </p>
        )}
        {entry.skillSource?.kind === 'skillhub' && (
          <p className="break-all text-xs">
            SkillHub：{entry.skillSource.namespace}/{entry.skillSource.slug} ·{' '}
            {entry.skillSource.version} · Ed25519 内容验签通过（不授予权限）
          </p>
        )}
        {entry.plugin && (
          <div className="space-y-1 text-xs break-words">
            <p>
              版本：{entry.plugin.version} · {entry.workspace ? '项目 ' + entry.workspace : '全局'}{' '}
              · 声明式 v{entry.plugin.compatibility}
            </p>
            <p>权限意图：{entry.plugin.permissions.join('、') || '无'}（不授予执行权限）</p>
            <p>技能：{entry.plugin.skills.join('、') || '无'}</p>
            {entry.plugin.commands.map((command) => (
              <p key={command.id}>
                命令：/{command.id} 任务 · {command.description}
              </p>
            ))}
            {entry.plugin.audit && <p>Hook：Run 结束时写入脱敏本地审计事件</p>}
            {entry.plugin.mcp.map((mcp) => (
              <p key={mcp.name} className="break-all">
                可信 MCP：{mcp.name} · {mcp.transport ?? '来源不可用'} {mcp.endpoint ?? ''} ·
                SHA-256 {mcp.digest}
              </p>
            ))}
            {entry.plugin.source.kind === 'github' && (
              <p className="break-all">
                GitHub：{entry.plugin.source.repository} · {entry.plugin.source.commit} /{' '}
                {entry.plugin.source.path}
              </p>
            )}
          </div>
        )}
        {entry.files?.length ? (
          <details className="text-xs">
            <summary>{entry.files.length} 个文件（脚本不执行）</summary>
            <ul className="mt-1 space-y-1">
              {entry.files.map((file) => (
                <li className="break-all" key={file.path}>
                  {file.path} · {file.size} B · SHA-256 {file.sha256.slice(0, 12)} ·{' '}
                  {file.readable ? '按需读取' : '不可执行/仅快照'}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
        <p className="break-all font-mono text-[11px] text-muted-foreground">
          SHA-256：{entry.digest}
        </p>
      </Details>
    </div>
  )
}

function Details({ compact, children }: { compact: boolean; children: React.ReactNode }) {
  return compact ? (
    <details className="text-xs space-y-2">
      <summary className="cursor-pointer font-medium">版本与贡献详情</summary>
      {children}
    </details>
  ) : (
    <>{children}</>
  )
}

/** 受管安装与实际会话工具目录分开；所有变更均经明确确认和服务端版本核对。 */
export function ToolInstallations({
  kind,
  session,
  view,
  filter,
  onInstalled,
}: {
  kind: 'mcp' | 'skill' | 'plugin'
  session?: string
  view: 'installed' | 'discover'
  filter: string
  onInstalled: () => void
}) {
  const [state, setState] = useState<InstallationState>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [confirmation, setConfirmation] = useState<Confirmation>()
  const operation = useRef<AbortController>(undefined)
  const mounted = useRef(false)
  const input = useRef<HTMLInputElement>(null)
  const [mcpConfirmed, setMcpConfirmed] = useState(false)
  const [pluginProject, setPluginProject] = useState(false)
  useEffect(() => setMcpConfirmed(false), [confirmation])
  const [registryQuery, setRegistryQuery] = useState('')
  const [registryPage, setRegistryPage] = useState<McpRegistryPage>()
  const [registrySearched, setRegistrySearched] = useState(false)
  const [registryStale, setRegistryStale] = useState(false)
  const [registryProject, setRegistryProject] = useState(false)
  async function discoverMcp(cursor?: string) {
    const controller = begin()
    if (!controller) return
    if (!cursor) {
      setRegistryPage(undefined)
      setRegistrySearched(false)
      setRegistryStale(false)
    }
    try {
      const params = new URLSearchParams({ q: registryQuery })
      if (cursor) params.set('cursor', cursor)
      const next = await api<McpRegistryPage>(
        endpoint + '/mcp/discover?' + params,
        undefined,
        controller.signal
      )
      if (!controller.signal.aborted) {
        setRegistryPage(next)
        setRegistrySearched(true)
        setRegistryStale(false)
      }
    } catch {
      if (!controller.signal.aborted) {
        setRegistryStale(!!cursor)
        setError(
          cursor
            ? '加载下一页失败，仍显示上次成功页面；请重试下一页。候选暂不可安装。'
            : '官方 MCP Registry 不可达或校验失败；可继续使用可信本地清单。'
        )
      }
    } finally {
      finish(controller)
    }
  }
  async function previewMcp(candidate: McpRegistryCandidate) {
    if (!state || registryStale) return
    const controller = begin()
    if (!controller) return
    try {
      const entry = await api<McpInstallPreview>(
        endpoint + '/mcp/preview',
        { id: candidate.id, session, project: registryProject },
        controller.signal
      )
      if (!controller.signal.aborted)
        setConfirmation({ entry, action: 'install', revision: state.revision, token: entry.token })
    } catch {
      if (!controller.signal.aborted) setError('候选已变化、名称冲突或作用域不可用')
    } finally {
      finish(controller)
    }
  }
  const [source, setSource] = useState<'skills.sh' | 'skillhub'>('skills.sh')
  const [query, setQuery] = useState('')
  const [discovered, setDiscovered] = useState<SkillDiscovery[]>([])
  const [searched, setSearched] = useState(false)
  const [repository, setRepository] = useState('')
  const [commit, setCommit] = useState('')
  const [skillPath, setSkillPath] = useState('')
  const [showGit, setShowGit] = useState(false)
  const directory = useRef<HTMLInputElement>(null)
  const labels: Record<Confirmation['action'], string> = {
    install: '安装',
    uninstall: '卸载',
    update: '更新',
    enable: '启用',
    disable: '禁用',
  }
  function begin() {
    if (!mounted.current || operation.current) return
    const controller = new AbortController()
    operation.current = controller
    setLoading(true)
    setError('')
    setNotice('')
    return controller
  }
  function finish(controller: AbortController) {
    if (operation.current === controller) {
      operation.current = undefined
      setLoading(false)
    }
  }
  async function load() {
    const controller = begin()
    if (!controller) return
    setConfirmation(undefined)
    try {
      const found = await api<InstallationState>(endpoint, undefined, controller.signal)
      if (!controller.signal.aborted) setState(found)
    } catch {
      if (!controller.signal.aborted) {
        setState(undefined)
        setError('无法读取受管安装清单，请刷新后重试。')
      }
    } finally {
      finish(controller)
    }
  }
  useEffect(() => {
    mounted.current = true
    void load()
    return () => {
      mounted.current = false
      operation.current?.abort()
      operation.current = undefined
    }
  }, [])
  function confirm(entry: InstallationEntry, action: Confirmation['action']) {
    if (!state || operation.current) return
    setConfirmation({ entry, action, revision: state.revision })
  }
  async function preview(file?: File) {
    if (!file || !state || operation.current) return
    if (file.name !== 'SKILL.md' || !file.size || file.size > 32_000) {
      setNotice('')
      setError('仅接受单个非空 UTF-8 SKILL.md，最大 32,000 字节，不支持脚本、压缩包或附件。')
      return
    }
    const revision = state.revision
    const controller = begin()
    if (!controller) return
    setConfirmation(undefined)
    try {
      const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
        await file.arrayBuffer()
      )
      if (controller.signal.aborted) return
      const entry = await api<SkillInstallPreview>(
        endpoint + '/skills/preview',
        { content },
        controller.signal
      )
      if (!controller.signal.aborted) {
        // 仅服务端校验通过、原始内容一致的预览可用于确认。
        if (entry.kind !== 'skill' || entry.content !== content) throw Error()
        setConfirmation({ entry, content, action: 'install', revision })
      }
    } catch {
      if (!controller.signal.aborted)
        setError('技能文件校验失败：请核对元数据、UTF-8 文本及敏感内容。')
    } finally {
      finish(controller)
    }
  }
  async function discover() {
    if (!query.trim()) return
    const controller = begin()
    if (!controller) return
    setDiscovered([])
    setSearched(false)
    try {
      const results = await api<SkillDiscovery[]>(
        endpoint + '/skills/discover?source=' + source + '&q=' + encodeURIComponent(query.trim()),
        undefined,
        controller.signal
      )
      if (!controller.signal.aborted) {
        setDiscovered(results)
        setSearched(true)
      }
    } catch {
      if (!controller.signal.aborted)
        setError('目录暂不可用；仍可导入本地技能。固定 GitHub 版本也需要网络。')
    } finally {
      finish(controller)
    }
  }
  async function previewPackage(
    input:
      | SkillRemote
      | { kind: 'skills.sh'; repository: string; name: string }
      | { kind: 'local'; name: string; files: SkillFile[] }
  ) {
    if (!state || operation.current) return
    const revision = state.revision,
      controller = begin()
    if (!controller) return
    setConfirmation(undefined)
    try {
      const entry = await api<SkillInstallPreview>(
        endpoint + '/skills/package-preview',
        input,
        controller.signal
      )
      if (!controller.signal.aborted && entry.token)
        setConfirmation({
          entry,
          content: entry.content,
          token: entry.token,
          revision,
          previousDigest: entry.previousDigest,
          action: entry.previousDigest ? 'update' : 'install',
        })
    } catch {
      if (!controller.signal.aborted)
        setError('技能包预览失败，请检查来源、版本、大小、路径或签名；原安装未改变。')
    } finally {
      finish(controller)
    }
  }
  async function previewPlugin(source: PluginSource, files?: SkillFile[]) {
    if (!state || operation.current) return
    const controller = begin()
    if (!controller) return
    setConfirmation(undefined)
    try {
      const entry = await api<PluginInstallPreview>(
        endpoint + '/plugins/preview',
        { source, files, session, project: pluginProject },
        controller.signal
      )
      if (!controller.signal.aborted)
        setConfirmation({
          entry,
          action: entry.previousDigest ? 'update' : 'install',
          revision: state.revision,
          token: entry.token,
          previousDigest: entry.previousDigest,
          content: entry.content,
        })
    } catch {
      if (!controller.signal.aborted)
        setError('插件预览失败：请核对 plugin.json、包路径、名称和可信 MCP；原安装未改变。')
    } finally {
      finish(controller)
    }
  }
  async function importDirectory(files: File[]) {
    if (!files.length || operation.current) return
    const root = files[0].webkitRelativePath.split('/')[0]
    if (
      !root ||
      files.length > 40 ||
      files.reduce((n, f) => n + f.size, 0) > 131072 ||
      files.some((f) => f.size > 32000 || !f.webkitRelativePath.startsWith(root + '/'))
    ) {
      setError('请选择单个扩展目录，最多 40 个文件，单文件 32,000 B，总量 128 KiB。')
      return
    }
    const controller = begin()
    if (!controller) return
    try {
      const encoded = await Promise.all(
        files.map(async (file) => {
          const data = await new Promise<string>((resolve, reject) => {
            const r = new FileReader()
            r.onload = () => resolve(String(r.result).split(',')[1] ?? '')
            r.onerror = () => reject(Error())
            r.readAsDataURL(file)
          })
          return { path: file.webkitRelativePath.slice(root.length + 1), data }
        })
      )
      if (controller.signal.aborted || !mounted.current) return
      finish(controller)
      if (kind === 'plugin') await previewPlugin({ kind: 'local' }, encoded)
      else await previewPackage({ kind: 'local', name: root, files: encoded })
    } catch {
      if (!controller.signal.aborted) setError('无法读取所选目录')
    } finally {
      finish(controller)
    }
  }
  async function change() {
    if (!confirmation || !state || confirmation.revision !== state.revision) return
    const controller = begin()
    if (!controller) return
    const { entry, action, revision, content, token, previousDigest } = confirmation
    const base = { name: entry.name, digest: entry.digest, revision, confirmed: true as const }
    try {
      let request: InstallationChange
      if (entry.kind === 'plugin' && token && (action === 'install' || action === 'update'))
        request = {
          ...base,
          kind: 'plugin',
          action,
          token,
          previousDigest,
          ...(mcpConfirmed ? { mcpConfirmed: true as const } : {}),
        }
      else if (
        entry.kind === 'plugin' &&
        (action === 'enable' || action === 'disable' || action === 'uninstall')
      )
        request = {
          ...base,
          kind: 'plugin',
          action,
          ...(mcpConfirmed ? { mcpConfirmed: true as const } : {}),
        }
      else if (entry.kind === 'mcp' && action === 'install' && token)
        request = { ...base, kind: 'mcp', action, token }
      else if (entry.kind === 'mcp' && action !== 'update')
        request = { ...base, kind: 'mcp', action }
      else if (
        entry.kind === 'skill' &&
        (action === 'uninstall' || action === 'enable' || action === 'disable')
      )
        request = { ...base, kind: 'skill', action }
      else if (entry.kind === 'skill' && token && (action === 'install' || action === 'update'))
        request = { ...base, kind: 'skill', action, token, previousDigest }
      else if (entry.kind === 'skill' && action === 'install' && content !== undefined)
        request = { ...base, kind: 'skill', action, content }
      else throw Error()
      const next = await api<InstallationState>(endpoint + '/change', request, controller.signal)
      if (!controller.signal.aborted) {
        setState(next)
        setConfirmation(undefined)
        if (action === 'install' || action === 'update') onInstalled()
        setNotice(
          next.restartRequired
            ? '受管清单已更新。重启后才会校验并启用；当前会话权限及启动快照不变。'
            : '受管清单已更新，与当前启动快照一致。'
        )
      }
    } catch {
      if (!controller.signal.aborted) {
        // 传输失败不猜测已经生效或自动重试。重新读取服务器状态再确认。
        setConfirmation(undefined)
        setState(undefined)
        setError('未能确认变更结果。请刷新受管清单，核对最新状态后再操作。')
      }
    } finally {
      finish(controller)
    }
  }
  const local = view === 'installed'
  const allEntries =
    kind === 'plugin'
      ? (state?.plugins ?? [])
      : kind === 'mcp'
        ? (state?.mcp ?? [])
        : (state?.skills ?? [])
  const entries = allEntries.filter((entry) =>
    [
      entry.name,
      entry.description,
      entry.source,
      entry.endpoint,
      entry.workspace || '全局',
      status(entry),
      entry.plugin?.version,
      entry.skillSource?.kind === 'github' ? entry.skillSource.repository : undefined,
      entry.skillSource?.kind === 'skillhub'
        ? entry.skillSource.slug + ' ' + entry.skillSource.version
        : undefined,
      entry.mcpRegistry?.version,
    ]
      .join(' ')
      .toLowerCase()
      .includes(filter.trim().toLowerCase())
  )
  return (
    <section aria-label="受管安装" className="min-w-0 space-y-3 rounded-xl border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">
          {local
            ? '受管清单'
            : kind === 'plugin'
              ? '添加插件'
              : kind === 'mcp'
                ? '发现 MCP'
                : '发现技能'}
        </h3>
        <div className="flex flex-wrap items-center gap-1">
          <Button variant="ghost" size="sm" disabled={loading} onClick={() => void load()}>
            <RefreshCw size={14} /> 刷新受管清单
          </Button>
          {kind === 'plugin' && (
            <>
              <input
                ref={(node) => {
                  directory.current = node
                  node?.setAttribute('webkitdirectory', '')
                }}
                type="file"
                multiple
                className="sr-only"
                tabIndex={-1}
                aria-label="选择插件目录"
                disabled={!state || loading}
                onChange={(e) => {
                  const files = Array.from(e.currentTarget.files ?? [])
                  e.currentTarget.value = ''
                  void importDirectory(files)
                }}
              />
              <Button
                variant="outline"
                size="sm"
                disabled={!state || loading}
                onClick={() => directory.current?.click()}
              >
                <FolderOpen size={14} /> 导入插件目录
              </Button>
            </>
          )}
          {kind === 'skill' && (
            <>
              <input
                ref={input}
                type="file"
                accept=".md"
                aria-label="选择 SKILL.md"
                className="sr-only"
                tabIndex={-1}
                disabled={!state || loading}
                onChange={(e) => {
                  const file = e.currentTarget.files?.[0]
                  e.currentTarget.value = ''
                  void preview(file)
                }}
              />
              <Button
                variant="outline"
                size="sm"
                disabled={!state || loading}
                onClick={() => input.current?.click()}
              >
                <FileUp size={14} /> 导入 SKILL.md
              </Button>
              <input
                ref={(node) => {
                  directory.current = node
                  node?.setAttribute('webkitdirectory', '')
                }}
                type="file"
                multiple
                className="sr-only"
                tabIndex={-1}
                aria-label="选择技能包目录"
                disabled={!state || loading}
                onChange={(e) => {
                  const files = Array.from(e.currentTarget.files ?? [])
                  e.currentTarget.value = ''
                  void importDirectory(files)
                }}
              />
              <Button
                variant="outline"
                size="sm"
                disabled={!state || loading}
                onClick={() => directory.current?.click()}
              >
                <FolderOpen size={14} /> 导入技能目录
              </Button>
            </>
          )}
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        {kind === 'plugin'
          ? '仅支持声明式 plugin.json 和相对技能包；确认后暂存，重启生效，不执行第三方代码。'
          : kind === 'skill'
            ? '技能包仅在点击预览时手动下载或读取。确认后暂存，重启生效；不运行脚本、不扩大权限。'
            : '仅管理管理员显式信任的本地来源，不下载或运行程序。安装/卸载仅更新待重启清单。'}
      </p>
      {kind === 'plugin' && (
        <div className="space-y-2 rounded-md border p-3 text-xs">
          {session && (
            <label className="flex gap-2 items-center">
              <Checkbox
                checked={pluginProject}
                onCheckedChange={(value) => setPluginProject(value === true)}
              />
              仅当前受信项目
            </label>
          )}
          {!local && (
            <Button variant="outline" size="sm" onClick={() => setShowGit(!showGit)}>
              固定 GitHub 插件版本
            </Button>
          )}
          {!local && showGit && (
            <div className="space-y-2">
              <Input
                aria-label="插件 GitHub 仓库"
                placeholder="owner/repository"
                className="w-full max-sm:h-11"
                value={repository}
                onChange={(e) => setRepository(e.target.value)}
                maxLength={150}
              />
              <Input
                aria-label="插件 GitHub commit"
                placeholder="40 位 commit SHA"
                className="w-full max-sm:h-11"
                value={commit}
                onChange={(e) => setCommit(e.target.value)}
                maxLength={40}
              />
              <Input
                aria-label="插件 GitHub 目录"
                placeholder="插件目录（可留空）"
                className="w-full max-sm:h-11"
                value={skillPath}
                onChange={(e) => setSkillPath(e.target.value)}
                maxLength={240}
              />
              <Button
                variant="outline"
                size="sm"
                disabled={!state || loading || !/^[a-f0-9]{40}$/.test(commit) || !repository.trim()}
                onClick={() =>
                  void previewPlugin({ kind: 'github', repository, commit, path: skillPath })
                }
              >
                预览 GitHub 插件
              </Button>
            </div>
          )}
        </div>
      )}
      {!local && kind === 'skill' && (
        <div className="space-y-2 rounded-md border p-3 text-xs">
          <p className="font-medium">公开技能目录（仅查询，不自动安装）</p>
          <div className="flex flex-wrap gap-2">
            <Select
              value={source}
              disabled={loading}
              onValueChange={(value) => {
                setSource(value === 'skillhub' ? 'skillhub' : 'skills.sh')
                setDiscovered([])
                setSearched(false)
                setError('')
              }}
            >
              <SelectTrigger aria-label="技能目录来源" className="max-sm:h-11">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="skills.sh">skills.sh</SelectItem>
                <SelectItem value="skillhub">腾讯 SkillHub</SelectItem>
              </SelectContent>
            </Select>
            <Input
              aria-label="技能目录搜索词"
              placeholder="搜索技能"
              className="min-w-0 flex-1 max-sm:h-11"
              value={query}
              maxLength={100}
              disabled={loading}
              onChange={(e) => {
                setQuery(e.target.value)
                setDiscovered([])
                setSearched(false)
                setError('')
              }}
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={loading || !query.trim()}
              onClick={() => void discover()}
            >
              查找技能
            </Button>
          </div>
          <p className="text-muted-foreground">
            skills.sh 使用可用的公开 CLI 查询接口；安装固定 GitHub commit。SkillHub
            固定命名空间、版本并验签；目录热度与签名不代表安全授权。
          </p>
          {searched && !discovered.length && (
            <p role="status" className="text-muted-foreground">
              没有找到匹配的公开技能。
            </p>
          )}
          {discovered.map((item, index) => (
            <div key={index} className="rounded border p-2 space-y-1">
              <p className="break-all font-medium">{item.name}</p>
              <p className="break-all text-muted-foreground">
                {item.repository ?? item.namespace + '/' + item.slug + ' · ' + item.version}
              </p>
              {item.description && <p className="break-words">{item.description}</p>}
              <Button
                size="sm"
                variant="outline"
                disabled={!state || loading}
                onClick={() =>
                  void previewPackage(
                    item.source === 'skills.sh'
                      ? { kind: 'skills.sh', repository: item.repository!, name: item.name }
                      : {
                          kind: 'skillhub',
                          slug: item.slug!,
                          namespace: item.namespace!,
                          version: item.version!,
                        }
                  )
                }
              >
                预览固定版本
              </Button>
            </div>
          ))}
          <Button size="sm" variant="ghost" onClick={() => setShowGit(!showGit)}>
            固定 GitHub commit 导入
          </Button>
          {showGit && (
            <div className="space-y-2">
              <Input
                aria-label="GitHub 仓库"
                placeholder="owner/repository"
                className="w-full max-sm:h-11"
                value={repository}
                onChange={(e) => setRepository(e.target.value)}
                maxLength={150}
              />
              <Input
                aria-label="GitHub commit"
                placeholder="40 位 commit SHA"
                className="w-full max-sm:h-11"
                value={commit}
                onChange={(e) => setCommit(e.target.value)}
                maxLength={40}
              />
              <Input
                aria-label="GitHub 技能目录"
                placeholder="技能目录（仓库根目录可留空）"
                className="w-full max-sm:h-11"
                value={skillPath}
                onChange={(e) => setSkillPath(e.target.value)}
                maxLength={240}
              />
              <Button
                variant="outline"
                size="sm"
                disabled={!state || loading || !/^[a-f0-9]{40}$/.test(commit) || !repository.trim()}
                onClick={() =>
                  void previewPackage({ kind: 'github', repository, commit, path: skillPath })
                }
              >
                预览 GitHub 技能
              </Button>
            </div>
          )}
        </div>
      )}
      {state?.restartRequired && (
        <p className="rounded-md border px-3 py-2 text-xs font-medium">
          待重启：当前启动快照与待生效清单不同，不会热加载。
        </p>
      )}
      {state?.activationError && (
        <p className="text-xs text-destructive">{state.activationError}</p>
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      {notice && <p className="text-xs text-muted-foreground">{notice}</p>}
      {loading && <p className="text-xs text-muted-foreground">正在核对受管清单…</p>}
      {state && (
        <>
          {local && !entries.length && (
            <p className="text-xs text-muted-foreground">
              {filter ? '没有匹配的受管条目。' : '当前没有受管安装。'}
            </p>
          )}
          {local &&
            entries.map((entry) => (
              <div key={entry.name + entry.digest} className="space-y-2 rounded-md border p-3">
                <EntrySummary entry={entry} compact />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Badge variant="outline" className="max-w-full whitespace-normal">
                    {status(entry)}
                  </Badge>
                  {entry.installed && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={loading}
                      onClick={() => confirm(entry, entry.enabled === false ? 'enable' : 'disable')}
                    >
                      <span className="max-w-40 truncate">
                        {entry.enabled === false ? '启用' : '禁用'} {entry.name}
                      </span>
                    </Button>
                  )}
                  {entry.installed && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={loading}
                      onClick={() => confirm(entry, 'uninstall')}
                    >
                      <span className="max-w-40 truncate">卸载 {entry.name}</span>
                    </Button>
                  )}
                </div>
              </div>
            ))}
          {!local && kind === 'mcp' && (
            <div className="space-y-2 border-t pt-3">
              <h4 className="text-sm font-medium">官方 MCP Registry</h4>
              <p className="text-xs text-muted-foreground">
                仅发现公开目录；仅可预览无需认证的 HTTPS Streamable HTTP 候选，不启动 stdio
                包、不执行命令。确认后暂存，重启才会连接。
              </p>
              <div className="flex flex-wrap gap-2">
                <Input
                  className="min-w-0 flex-1 max-sm:h-11"
                  aria-label="搜索官方 MCP Registry"
                  maxLength={120}
                  value={registryQuery}
                  disabled={loading}
                  onChange={(e) => {
                    setRegistryQuery(e.target.value)
                    setRegistryPage(undefined)
                    setRegistrySearched(false)
                    setRegistryStale(false)
                    setError('')
                  }}
                />
                <Button variant="outline" disabled={loading} onClick={() => void discoverMcp()}>
                  查询 Registry
                </Button>
              </div>
              {session && (
                <label className="flex gap-2 items-center text-xs">
                  <Checkbox
                    checked={registryProject}
                    onCheckedChange={(value) => setRegistryProject(value === true)}
                  />
                  仅当前受信项目（普通聊天不可安装）
                </label>
              )}
              {registrySearched && !registryPage?.servers.length && (
                <p role="status" className="text-xs text-muted-foreground">
                  没有找到匹配的公开 MCP 服务。
                </p>
              )}
              {registryStale && <Badge variant="outline">上次成功页面 · 安装暂停</Badge>}
              {registryPage?.servers.map((candidate) => (
                <div key={candidate.id} className="rounded border p-2 space-y-1 text-xs">
                  <strong className="break-all">
                    {candidate.name} · {candidate.version}
                  </strong>
                  <p className="break-words">{candidate.description}</p>
                  {candidate.endpoint && (
                    <p className="break-all text-muted-foreground">{candidate.endpoint}</p>
                  )}
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={loading || registryStale || !candidate.installable}
                    onClick={() => void previewMcp(candidate)}
                  >
                    {candidate.installable ? '预览安装' : '此传输需手动可信配置'}
                  </Button>
                </div>
              ))}
              {registryPage?.cursor && (
                <Button
                  variant="outline"
                  disabled={loading}
                  onClick={() => void discoverMcp(registryPage.cursor)}
                >
                  {registryStale ? '重试下一页' : '下一页'}
                </Button>
              )}
              <h4 className="text-sm font-medium">可信安装清单</h4>
              {state.manifestError && (
                <p className="text-xs text-destructive">{state.manifestError}</p>
              )}
              {!state.manifestConfigured && (
                <p className="text-xs text-muted-foreground">
                  未配置服务端 AGENT_MCP_INSTALL_FILE。本页面不接受自定义服务器地址、命令或凭据。
                </p>
              )}
              {state.manifestConfigured && !state.candidates.length && !state.manifestError && (
                <p className="text-xs text-muted-foreground">没有可安装的可信候选。</p>
              )}
              {state.candidates.map((entry) => (
                <div key={entry.name + entry.digest} className="space-y-2 rounded-md border p-3">
                  <EntrySummary entry={entry} />
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={loading}
                    onClick={() => confirm(entry, 'install')}
                  >
                    安装 {entry.name}
                  </Button>
                </div>
              ))}
            </div>
          )}
        </>
      )}
      <Dialog
        open={!!confirmation}
        onOpenChange={(open) => !open && !loading && setConfirmation(undefined)}
      >
        {confirmation && (
          <DialogContent
            className="max-h-[88dvh] overflow-x-hidden overflow-y-auto max-sm:[&_button[data-slot=button]]:min-h-11 sm:max-w-lg"
            showCloseButton={!loading}
          >
            <DialogTitle>确认{labels[confirmation.action]}受管工具</DialogTitle>
            <DialogDescription>
              请核对名称、来源及完整指纹。本次仅暂存清单，重启后由服务端重新验证；不会连接
              MCP、运行技能或扩大权限。
            </DialogDescription>
            <div className="rounded-md border p-3">
              <EntrySummary entry={confirmation.entry} />
            </div>
            <p className="break-all text-xs text-muted-foreground">
              当前清单版本：{confirmation.revision}
            </p>
            {confirmation.previousDigest && (
              <p className="text-xs break-all">
                旧版本 SHA-256：{confirmation.previousDigest}，确认后仅暂存更新；当前运行快照不变。
              </p>
            )}
            {confirmation.content !== undefined && (
              <>
                <p className="text-sm font-medium">
                  {confirmation.entry.kind === 'plugin'
                    ? '插件技能原始文本（仅预览）'
                    : 'SKILL.md 原始文本（仅预览）'}
                </p>
                <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-md border p-2 text-xs">
                  {confirmation.content}
                </pre>
              </>
            )}
            {!!confirmation.entry.plugin?.mcp.length &&
              ['install', 'update', 'enable'].includes(confirmation.action) && (
                <label className="flex gap-2 text-sm items-start">
                  <Checkbox
                    checked={mcpConfirmed}
                    onCheckedChange={(value) => setMcpConfirmed(value === true)}
                  />
                  我单独确认上方可信 MCP 绑定；重启后才会建立真实连接，仍受工具权限和审批限制。
                </label>
              )}
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                variant="outline"
                disabled={loading}
                onClick={() => setConfirmation(undefined)}
              >
                取消
              </Button>
              <Button
                disabled={
                  loading ||
                  (!!confirmation.entry.plugin?.mcp.length &&
                    ['install', 'update', 'enable'].includes(confirmation.action) &&
                    !mcpConfirmed)
                }
                onClick={() => void change()}
              >
                {loading ? '正在保存…' : '确认' + labels[confirmation.action]}
              </Button>
            </div>
          </DialogContent>
        )}
      </Dialog>
    </section>
  )
}
