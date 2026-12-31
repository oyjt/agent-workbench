import type { SkillInfo } from '@agent-workbench/protocol/search'
import { Tabs, TabsList, TabsTrigger, TabsContent } from './ui/tabs.tsx'
import { useState, useEffect, useRef } from 'react'
import type { ToolInfo, ManagementInfo, McpTestResult } from '@agent-workbench/protocol/search'
import { api } from '../lib/api.ts'
import { Button } from './ui/button.tsx'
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
}: {
  session?: string
  request?: number
  initialTab?: 'skills'
  onSkill?: (session: string | undefined, skill: SkillInfo) => boolean
}) {
  const [open, setOpen] = useState(false),
    [items, setItems] = useState<ToolInfo[]>([]),
    [management, setManagement] = useState<ManagementInfo>({ mcp: [], skills: [] }),
    [tab, setTab] = useState<'tools' | 'mcp' | 'skills'>('tools'),
    [results, setResults] = useState<Record<string, McpTestResult>>({}),
    [testing, setTesting] = useState(''),
    [preview, setPreview] = useState<{ name: string; content: string }>(),
    [error, setError] = useState(''),
    [loading, setLoading] = useState(false),
    [skillQuery, setSkillQuery] = useState('')
  const generation = useRef(0)
  const query = session ? '?session=' + encodeURIComponent(session) : ''
  useEffect(() => {
    if (request) {
      setOpen(true)
      if (initialTab) setTab(initialTab)
    }
  }, [request, initialTab])
  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    generation.current++
    setError('')
    setItems([])
    setManagement({ mcp: [], skills: [] })
    setSkillQuery('')
    setResults({})
    setPreview(undefined)
    setTesting('')
    setLoading(true)
    Promise.all([
      api<{ tools: ToolInfo[] }>('/api/tools' + query, undefined, controller.signal),
      api<ManagementInfo>('/api/tools/management' + query, undefined, controller.signal),
    ])
      .then(([res, details]) => {
        setItems(res.tools)
        setManagement(details)
      })
      .catch(() => {
        if (!controller.signal.aborted) setError('无法读取当前工具列表')
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => {
      controller.abort()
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
  async function inspect(name: string) {
    const current = generation.current
    setPreview(undefined)
    setError('')
    try {
      const result = await api<{ content: string }>(
        '/api/tools/skills/' + encodeURIComponent(name) + query
      )
      if (generation.current === current) setPreview({ name, content: result.content })
    } catch {
      if (generation.current === current) setError('技能无法预览（权限、文件变化或校验失败）')
    }
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-h-[82dvh] overflow-auto sm:max-w-xl">
        <DialogTitle>工具管理</DialogTitle>
        <DialogDescription>
          当前执行配置的工具目录。探测与候选不表示已运行；权限仍由服务端策略、搜索模式、工作区和审批共同决定。
        </DialogDescription>
        <Tabs
          value={tab}
          onValueChange={(value) => {
            setTab(value as typeof tab)
            setError('')
          }}
          activationMode="manual"
        >
          <TabsList aria-label="工具管理分类" className="w-full">
            <TabsTrigger value="tools">工具</TabsTrigger>
            <TabsTrigger value="mcp">MCP</TabsTrigger>
            <TabsTrigger value="skills">Skills</TabsTrigger>
          </TabsList>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          {loading && <p className="text-sm text-muted-foreground">正在读取…</p>}
          <TabsContent value="tools" className="divide-y">
            {!items.length && !loading && (
              <p className="text-sm text-muted-foreground">无可用工具。</p>
            )}
            {items.map((item) => (
              <div className="py-3" key={item.name}>
                <div className="flex items-center gap-2 text-sm font-medium">
                  <span>{item.name}</span>
                  <span className="ml-auto text-xs text-muted-foreground">
                    {({ allow: '允许', ask: '待审批', deny: '禁止' } as const)[item.permission]}
                    {item.deferred ? ' · 按需' : ''}
                  </span>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {sourceLabels[item.sourceKind]} · {item.sourceId} ·{' '}
                  {availabilityLabels[item.availability]}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">{item.description}</p>
              </div>
            ))}
          </TabsContent>
          <TabsContent value="mcp" className="space-y-3 text-sm">
            <ToolInstallations kind="mcp" />
            <h3 className="font-medium">当前会话 · 已发现服务（外部配置只读）</h3>
            <p className="text-xs text-muted-foreground">
              以下为服务启动时真实发现的工具和不可用节点。测试会新建短连接（stdio
              会启动已配置的进程），仅握手与发现工具，不执行或启用工具。
            </p>
            {!management.mcp.length && !loading && (
              <p>当前配置未注册 MCP 服务，或会话配置已失效。</p>
            )}
            {management.mcp.map((server) => (
              <section key={server.name} className="rounded-lg border p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <strong>{server.name}</strong>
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
                    {testLabels[results[server.name].status]} · {results[server.name].durationMs}ms
                    {results[server.name].toolCount !== undefined
                      ? ' · ' +
                        results[server.name].toolCount +
                        ' 个工具' +
                        (results[server.name].hasMore ? '（有后续页）' : '')
                      : ''}
                  </p>
                )}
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
          </TabsContent>
          <TabsContent value="skills" className="space-y-3 text-sm">
            <ToolInstallations kind="skill" />
            <h3 className="font-medium">当前会话 · 技能目录（外部配置只读）</h3>
            <p className="text-xs text-muted-foreground">
              技能来自受信任的服务端目录。这里仅校验元数据和预览文本，不执行技能。
            </p>
            <Input
              aria-label="筛选当前技能"
              placeholder="按名称或描述筛选"
              value={skillQuery}
              onChange={(event) => setSkillQuery(event.target.value)}
            />
            {!management.skills.length && !loading && <p>当前配置没有可管理的技能。</p>}
            {management.skills
              .filter((skill) =>
                (skill.name + ' ' + (skill.description ?? ''))
                  .toLowerCase()
                  .includes(skillQuery.trim().toLowerCase())
              )
              .map((skill) => (
                <section key={skill.name + '-' + skill.valid} className="rounded-lg border p-3">
                  <div className="flex items-center gap-2 justify-between">
                    <strong>{skill.name}</strong>
                    <span className="text-xs text-muted-foreground">
                      {skill.valid ? '校验通过' : '元数据无效或文件不可读'}
                    </span>
                    {skill.valid && (
                      <Button variant="outline" size="sm" onClick={() => void inspect(skill.name)}>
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
                      引用 {skill.name}
                    </Button>
                  )}
                  {skill.scope && (
                    <p className="text-xs text-muted-foreground">
                      来源：
                      {
                        {
                          directory: '管理员目录',
                          project: '项目技能',
                          managed: '受管安装',
                          plugin: '可信扩展贡献',
                        }[skill.scope]
                      }
                    </p>
                  )}
                  {skill.files?.length ? (
                    <p className="text-xs text-muted-foreground">
                      {skill.files.length} 个冻结文件 · 脚本不执行
                    </p>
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
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  )
}
