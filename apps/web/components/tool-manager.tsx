import type { McpReference, McpReferenceItem, SkillInfo } from '@agent-workbench/protocol/search'
import { Tabs, TabsList, TabsTrigger, TabsContent } from './ui/tabs.tsx'
import { useState, useEffect, useRef } from 'react'
import type { ToolInfo, ManagementInfo, McpTestResult } from '@agent-workbench/protocol/search'
import { api } from '../lib/api.ts'
import { Button } from './ui/button.tsx'
import { Badge } from './ui/badge.tsx'
import { Package, Cable, Blocks, Wrench, Search } from 'lucide-react'
import { Input } from './ui/input.tsx'
import { ToolInstallations } from './tool-installations.tsx'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './ui/dialog.tsx'

const unavailableLabels = {
  timeout: '连接或工具发现超时',
  limit: '工具发现超过分页或数量限制',
  'invalid-tools': '工具名称无效或冲突',
  'discovery-failed': '工具发现失败',
  'connection-failed': '连接失败',
  'cleanup-failed': '连接关闭未确认',
  'authorization-required': '需要用户授权后重启',
}
const sourceLabels = {
  builtin: '内置',
  workspace: '工作区',
  skill: '技能',
  mcp: 'MCP',
  plugin: '可信本地扩展',
  provider: '模型供应商',
  runtime: 'Run',
} as const
const availabilityLabels = {
  registered: '已注册',
  'probe-only': '启动时探测，运行时重新核对',
  'run-bound': '运行时绑定',
  'provider-native': '供应商执行',
  'request-parameter': '请求参数，不是本地工具',
  disabled: '未启用',
} as const

const testLabels = {
  connected: '握手与工具发现成功',
  failed: '连接或工具发现失败',
  changed: '服务端配置已变更，请重启服务重新确认',
  unavailable: '服务不可用',
}
export function ToolManager({
  session,
  request,
  initialTab,
  onSkill,
  onMcp,
}: {
  session?: string
  request?: number
  initialTab?: 'skills'
  onMcp?: (session: string | undefined, reference: McpReference, item: McpReferenceItem) => boolean
  onSkill?: (session: string | undefined, skill: SkillInfo) => boolean
}) {
  const [open, setOpen] = useState(false),
    [items, setItems] = useState<ToolInfo[]>([]),
    [management, setManagement] = useState<ManagementInfo>({ mcp: [], skills: [] }),
    [tab, setTab] = useState<'tools' | 'mcp' | 'skills' | 'plugins'>('skills'),
    [view, setView] = useState<'installed' | 'discover'>('installed'),
    [results, setResults] = useState<Record<string, McpTestResult>>({}),
    [testing, setTesting] = useState(''),
    [preview, setPreview] = useState<{ name: string; content: string }>(),
    [error, setError] = useState(''),
    [loading, setLoading] = useState(false),
    [filter, setFilter] = useState(''),
    [authorization, setAuthorization] = useState<string>(),
    [oauthAction, setOauthAction] = useState(''),
    [mcpChoice, setMcpChoice] = useState<{
      server: string
      item: McpReferenceItem
      args: Record<string, string>
    }>()
  const generation = useRef(0)
  const confirmation = useRef<HTMLDivElement>(null)
  const skillPreview = useRef<AbortController>(undefined)
  const chosenId = mcpChoice?.item.id
  useEffect(() => {
    if (chosenId) confirmation.current?.scrollIntoView({ block: 'nearest' })
  }, [chosenId])
  const query = session ? '?session=' + encodeURIComponent(session) : ''
  useEffect(() => {
    if (request) {
      setOpen(true)
      setTab(initialTab ?? 'skills')
      setView('installed')
      setFilter('')
    }
  }, [request, initialTab])
  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    generation.current++
    setError('')
    setItems([])
    setManagement({ mcp: [], skills: [] })
    setFilter('')
    setResults({})
    setPreview(undefined)
    setMcpChoice(undefined)
    setAuthorization(undefined)
    setOauthAction('')
    setTesting('')
    setLoading(true)
    Promise.all([
      api<{ tools: ToolInfo[] }>('/api/tools' + query, undefined, controller.signal),
      api<ManagementInfo>('/api/tools/management' + query, undefined, controller.signal),
    ])
      .then(([res, details]) => {
        if (!controller.signal.aborted) {
          setItems(res.tools)
          setManagement(details)
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setError('无法读取当前工具列表')
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => {
      controller.abort()
      skillPreview.current?.abort()
      generation.current++
    }
  }, [open, query, request])
  async function test(name: string) {
    const current = generation.current
    setTesting(name)
    setError('')
    try {
      const result = await api<McpTestResult>('/api/tools/mcp/test', { session, name })
      if (generation.current === current) setResults((old) => ({ ...old, [name]: result }))
    } catch {
      if (generation.current === current)
        setError('无法执行连接测试，请检查当前配置或等待其他测试完成')
    } finally {
      if (generation.current === current) setTesting('')
    }
  }
  async function authorize(name: string, forget = false) {
    if (oauthAction) return
    const current = generation.current
    setOauthAction(name)
    setAuthorization(undefined)
    setError('')
    try {
      if (forget) {
        await api('/api/tools/mcp/oauth/forget', { name, session, confirmed: true })
        if (generation.current === current) setError('本地凭据已删除；请重启服务以结束旧执行快照。')
      } else {
        const result = await api<{ authorizationUrl: string }>('/api/tools/mcp/oauth/begin', {
          name,
          session,
          confirmed: true,
        })
        if (generation.current === current) setAuthorization(result.authorizationUrl)
      }
    } catch {
      if (generation.current === current) setError('OAuth 操作未确认；请检查服务端可信配置。')
    } finally {
      if (generation.current === current) setOauthAction('')
    }
  }
  async function inspect(name: string) {
    const current = generation.current
    skillPreview.current?.abort()
    const abort = new AbortController()
    skillPreview.current = abort
    setPreview(undefined)
    setError('')
    try {
      const result = await api<{ content: string }>(
        '/api/tools/skills/' + encodeURIComponent(name) + query,
        undefined,
        abort.signal
      )
      if (!abort.signal.aborted && generation.current === current)
        setPreview({ name, content: result.content })
    } catch {
      if (!abort.signal.aborted && generation.current === current)
        setError('技能无法预览（权限、文件变化或校验失败）')
    }
  }
  const matches = (...fields: (string | undefined)[]) =>
    fields.join(' ').toLowerCase().includes(filter.trim().toLowerCase())
  const local = view === 'installed'
  const tools = items.filter((item) =>
    matches(
      item.name,
      item.description,
      item.sourceId,
      sourceLabels[item.sourceKind],
      availabilityLabels[item.availability]
    )
  )
  const servers = management.mcp.filter((server) =>
    matches(
      server.name,
      server.transport,
      server.workspace,
      server.status,
      server.reason && unavailableLabels[server.reason],
      ...server.tools.map((tool) => tool.name),
      ...(server.references ?? []).map((item) => item.name)
    )
  )
  const skills = management.skills.filter((skill) =>
    matches(
      skill.name,
      skill.description,
      skill.scope,
      skill.plugin,
      skill.source?.kind,
      skill.source?.kind === 'github' ? skill.source.repository : undefined,
      skill.source?.kind === 'skillhub'
        ? skill.source.namespace + '/' + skill.source.slug
        : undefined
    )
  )
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-h-[88dvh] min-w-0 overflow-x-hidden overflow-y-auto p-4 max-sm:[&_button[data-slot=button]]:min-h-11 sm:max-w-2xl sm:p-6">
        <DialogTitle>扩展管理</DialogTitle>
        <DialogDescription>
          统一管理技能、MCP 和声明式插件。安装与当前会话权限分离；确认后暂存，重启才会生效。
        </DialogDescription>
        <Tabs
          value={tab}
          onValueChange={(value) => {
            setTab(value as typeof tab)
            setView('installed')
            setFilter('')
            skillPreview.current?.abort()
            setPreview(undefined)
            setMcpChoice(undefined)
            setAuthorization(undefined)
            setError('')
          }}
          activationMode="manual"
        >
          <TabsList aria-label="扩展管理分类" className="w-full max-sm:h-12">
            <TabsTrigger value="skills" className="px-1.5">
              <Package className="hidden sm:block" />
              Skills
            </TabsTrigger>
            <TabsTrigger value="mcp" className="px-1.5">
              <Cable className="hidden sm:block" />
              MCP
            </TabsTrigger>
            <TabsTrigger value="plugins" className="px-1.5">
              <Blocks className="hidden sm:block" />
              Plugins
            </TabsTrigger>
            <TabsTrigger value="tools" className="px-1.5">
              <Wrench className="hidden sm:block" />
              工具
            </TabsTrigger>
          </TabsList>
          <div className="flex flex-wrap items-center gap-2">
            {tab !== 'tools' && (
              <div className="flex rounded-lg border bg-muted/40 p-0.5" aria-label="扩展列表范围">
                <Button
                  size="sm"
                  variant={local ? 'secondary' : 'ghost'}
                  aria-pressed={local}
                  className="max-sm:min-h-11"
                  onClick={() => {
                    setView('installed')
                    setFilter('')
                  }}
                >
                  已安装
                </Button>
                <Button
                  size="sm"
                  variant={!local ? 'secondary' : 'ghost'}
                  aria-pressed={!local}
                  className="max-sm:min-h-11"
                  onClick={() => {
                    setView('discover')
                    skillPreview.current?.abort()
                    setPreview(undefined)
                    setMcpChoice(undefined)
                    setAuthorization(undefined)
                  }}
                >
                  发现
                </Button>
              </div>
            )}
            {(local || tab === 'tools') && (
              <div className="relative min-w-0 flex-1">
                <Search
                  size={16}
                  aria-hidden="true"
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
                />
                <Input
                  aria-label="筛选本地扩展"
                  placeholder="按名称、来源或描述筛选"
                  value={filter}
                  onChange={(event) => setFilter(event.target.value)}
                  className="pl-9 max-sm:h-11"
                />
              </div>
            )}
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          {loading && <p className="text-sm text-muted-foreground">正在读取…</p>}
          <TabsContent value="tools" className="divide-y">
            {!tools.length && !loading && (
              <p className="text-sm text-muted-foreground">
                {filter ? '没有匹配的工具。' : '无可用工具。'}
              </p>
            )}
            {tools.map((item) => (
              <div className="py-3" key={item.name}>
                <div className="flex flex-wrap items-center justify-between gap-2 text-sm font-medium">
                  <span className="min-w-0 break-all">{item.name}</span>
                  <Badge variant="outline">
                    {({ allow: '允许', ask: '待审批', deny: '禁止' } as const)[item.permission]}
                    {item.deferred ? ' · 按需' : ''}
                  </Badge>
                </div>
                <p className="mt-1 text-xs break-words text-muted-foreground">
                  {sourceLabels[item.sourceKind]} · {item.sourceId} ·{' '}
                  {availabilityLabels[item.availability]}
                </p>
                <p className="mt-1 text-xs break-words text-muted-foreground">{item.description}</p>
              </div>
            ))}
          </TabsContent>
          <TabsContent value="plugins" className="space-y-3 text-sm">
            <ToolInstallations
              key={session ?? 'global'}
              kind="plugin"
              session={session}
              view={view}
              filter={filter}
              onInstalled={() => {
                setView('installed')
                setFilter('')
              }}
            />
          </TabsContent>
          <TabsContent value="mcp" className="space-y-3 text-sm">
            <ToolInstallations
              key={session ?? 'global'}
              kind="mcp"
              session={session}
              view={view}
              filter={filter}
              onInstalled={() => {
                setView('installed')
                setFilter('')
              }}
            />
            {local && (
              <>
                <h3 className="font-medium">当前会话 · 启动连接快照</h3>
                <p className="text-xs text-muted-foreground">
                  以下为服务启动时真实发现的工具和不可用节点。测试会新建短连接（stdio
                  会启动已配置的进程），仅握手与发现工具，不执行或启用工具。
                </p>
                {!servers.length && !loading && (
                  <p className="text-muted-foreground">
                    {filter
                      ? '没有匹配的 MCP 服务。'
                      : '当前配置未注册 MCP 服务，或会话配置已失效。'}
                  </p>
                )}
                {servers.map((server) => (
                  <section key={server.name} className="rounded-lg border p-3 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <strong className="break-all">{server.name}</strong>
                        <p className="text-xs text-muted-foreground">
                          {server.transport} ·{' '}
                          {server.status === 'available'
                            ? '启动时发现 ' + server.tools.length + ' 个工具'
                            : '启动不可用，未注册工具'}
                        </p>
                      </div>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={!!testing}
                        onClick={() => void test(server.name)}
                      >
                        {testing === server.name ? '测试中…' : '测试连接'}
                      </Button>
                    </div>
                    {server.status === 'unavailable' && (
                      <p className="text-xs text-muted-foreground">
                        {server.reason ? unavailableLabels[server.reason] : '连接不可用'}
                        ；修正后重启服务才会重新发现。
                      </p>
                    )}
                    {results[server.name] && (
                      <p role="status" className="text-xs">
                        {testLabels[results[server.name].status]} ·{' '}
                        {results[server.name].durationMs}ms
                        {results[server.name].toolCount !== undefined
                          ? ' · ' +
                            results[server.name].toolCount +
                            ' 个工具' +
                            (results[server.name].hasMore ? '（有后续页）' : '')
                          : ''}
                      </p>
                    )}
                    {server.oauth && (
                      <div className="flex flex-wrap gap-2">
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={!!oauthAction}
                          onClick={() => void authorize(server.name)}
                        >
                          发起 OAuth 授权
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={!!oauthAction}
                          onClick={() => void authorize(server.name, true)}
                        >
                          清除本地凭据
                        </Button>
                      </div>
                    )}
                    {server.capabilities && (
                      <p className="text-xs text-muted-foreground">
                        协商能力：{server.capabilities.tools ? 'Tools ' : ''}
                        {server.capabilities.resources ? 'Resources ' : ''}
                        {server.capabilities.prompts ? 'Prompts' : ''}
                        {server.workspace ? ' · 项目 ' + server.workspace : ' · 全局'}
                      </p>
                    )}
                    {server.references?.map((item) => (
                      <div
                        key={item.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-2"
                      >
                        <span className="break-all">
                          {item.kind === 'resource' ? 'Resource' : 'Prompt'} · {item.name}
                        </span>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={!session || !item.manualAllowed || !onMcp}
                          onClick={() => setMcpChoice({ server: server.name, item, args: {} })}
                        >
                          <span className="truncate max-w-40">引用 {item.name}</span>
                        </Button>
                      </div>
                    ))}
                    {server.tools.map((tool) => (
                      <details key={tool.name} className="min-w-0 rounded border p-2">
                        <summary className="cursor-pointer break-all">{tool.name} · Schema</summary>
                        <p className="mt-2 text-xs text-muted-foreground">
                          结构化字段预览（不包含默认值、示例等扩展属性）
                        </p>
                        <pre className="mt-2 whitespace-pre-wrap break-all text-xs">
                          {tool.schema ?? '结构不可用或超过预览上限'}
                        </pre>
                      </details>
                    ))}
                  </section>
                ))}
                {authorization && (
                  <div className="rounded border p-3 space-y-2 text-xs">
                    <p>
                      授权请求已准备。请检查第三方授权页面，仅在同意所需权限时确认；随后重启工作台。
                    </p>
                    <a
                      className="underline"
                      href={authorization}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      打开授权页面
                    </a>
                    <Button size="sm" variant="ghost" onClick={() => setAuthorization(undefined)}>
                      关闭
                    </Button>
                  </div>
                )}
                {mcpChoice && (
                  <div
                    className="rounded-md border p-3 space-y-2"
                    ref={confirmation}
                    role="group"
                    aria-label="确认 MCP 引用"
                  >
                    <h4 className="font-medium">确认引用 {mcpChoice.item.name}</h4>
                    <p className="text-xs text-muted-foreground">
                      发送时向受信服务发起一次读取/Prompt
                      获取，返回的原始文本仅作为不可信引用资料。不会调用其他工具，不授予权限。
                    </p>
                    {mcpChoice.item.arguments?.map((arg) => (
                      <label key={arg.name} className="block text-xs">
                        {arg.name}
                        {arg.required ? ' *' : ''}
                        <Input
                          maxLength={2000}
                          value={mcpChoice.args[arg.name] ?? ''}
                          onChange={(e) =>
                            setMcpChoice({
                              ...mcpChoice,
                              args: { ...mcpChoice.args, [arg.name]: e.target.value },
                            })
                          }
                        />
                      </label>
                    ))}
                    <div className="flex gap-2 justify-end">
                      <Button variant="outline" onClick={() => setMcpChoice(undefined)}>
                        取消
                      </Button>
                      <Button
                        disabled={mcpChoice.item.arguments?.some(
                          (a) => a.required && !mcpChoice.args[a.name]
                        )}
                        onClick={() => {
                          if (
                            onMcp?.(
                              session,
                              {
                                server: mcpChoice.server,
                                kind: mcpChoice.item.kind,
                                id: mcpChoice.item.id,
                                confirmed: true,
                                ...(mcpChoice.item.kind === 'prompt'
                                  ? { arguments: mcpChoice.args }
                                  : {}),
                              },
                              mcpChoice.item
                            )
                          ) {
                            setMcpChoice(undefined)
                            setOpen(false)
                          }
                        }}
                      >
                        确认添加到输入框
                      </Button>
                    </div>
                  </div>
                )}
              </>
            )}
          </TabsContent>
          <TabsContent value="skills" className="space-y-3 text-sm">
            <ToolInstallations
              key={session ?? 'global'}
              kind="skill"
              view={view}
              filter={filter}
              onInstalled={() => {
                setView('installed')
                setFilter('')
              }}
            />
            {local && (
              <>
                <h3 className="font-medium">当前会话 · 可用技能快照</h3>
                <p className="text-xs text-muted-foreground">
                  技能来自受信任的服务端目录。这里仅校验元数据和预览文本，不执行技能。
                </p>
                {!skills.length && !loading && (
                  <p className="text-muted-foreground">
                    {filter ? '没有匹配的技能。' : '当前配置没有可管理的技能。'}
                  </p>
                )}
                {skills.map((skill) => (
                  <section key={skill.name + '-' + skill.valid} className="rounded-lg border p-3">
                    <div className="flex flex-wrap items-center gap-2 justify-between">
                      <strong className="min-w-0 break-all">{skill.name}</strong>
                      <Badge variant="outline">
                        {skill.valid ? '校验通过' : '元数据无效或文件不可读'}
                      </Badge>
                      {skill.valid && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => void inspect(skill.name)}
                        >
                          预览
                        </Button>
                      )}
                    </div>
                    {skill.valid && skill.digest && onSkill && (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={!skill.manualAllowed}
                        title={
                          !skill.manualAllowed
                            ? '当前策略不允许直接引用；模型调用仍按审批执行'
                            : undefined
                        }
                        onClick={() => {
                          if (onSkill(session, skill)) setOpen(false)
                        }}
                      >
                        <span className="truncate max-w-56">引用 {skill.name}</span>
                      </Button>
                    )}
                    {skill.scope && (
                      <p className="text-xs text-muted-foreground">
                        来源：
                        {
                          {
                            directory: '管理员目录 · 全局',
                            project: '项目技能',
                            managed: '受管安装 · 全局',
                            plugin: '声明式插件贡献',
                          }[skill.scope]
                        }
                      </p>
                    )}
                    {skill.source?.kind === 'github' && (
                      <p className="text-xs break-all text-muted-foreground">
                        GitHub：{skill.source.repository} · {skill.source.commit} /{' '}
                        {skill.source.path || '仓库根目录'}
                      </p>
                    )}
                    {skill.source?.kind === 'skillhub' && (
                      <p className="text-xs break-all text-muted-foreground">
                        SkillHub：{skill.source.namespace}/{skill.source.slug} ·{' '}
                        {skill.source.version} · 内容验签通过（不授予权限）
                      </p>
                    )}
                    {skill.plugin && (
                      <p className="text-xs text-muted-foreground break-all">
                        插件：{skill.plugin}
                      </p>
                    )}
                    {skill.files?.length ? (
                      <details className="text-xs mt-2">
                        <summary className="cursor-pointer">
                          {skill.files.length} 个冻结文件 · 脚本不执行
                        </summary>
                        <ul className="space-y-1 pt-1">
                          {skill.files.map((file) => (
                            <li key={file.path} className="break-all">
                              {file.path} · {file.size} B ·{' '}
                              {file.readable ? '按需读取' : '仅快照/不可执行'}
                            </li>
                          ))}
                        </ul>
                      </details>
                    ) : null}
                    {skill.digest && (
                      <p className="text-[11px] break-all text-muted-foreground">
                        SHA-256：{skill.digest}
                      </p>
                    )}
                    {skill.description && <p className="text-xs mt-2">{skill.description}</p>}
                    {preview?.name === skill.name && (
                      <pre className="mt-3 max-h-64 overflow-auto whitespace-pre-wrap break-all text-xs rounded border p-2">
                        {preview.content}
                      </pre>
                    )}
                  </section>
                ))}
              </>
            )}
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  )
}
