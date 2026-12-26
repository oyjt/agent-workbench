import { useRef, useState, type ReactNode } from 'react'
import { FileUp, Plus, Settings2, Trash2 } from 'lucide-react'
import {
  type ModelSetting,
  reasoningEffortSchema,
  type Settings,
  type WorkspaceSetting,
} from '@agent-workbench/protocol/api'
import type { SearchSettings } from '@agent-workbench/protocol/search'
import { api } from '../lib/api.ts'
import { Button } from './ui/button.tsx'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from './ui/dialog.tsx'

const inputClass = 'aw-field mt-1 h-9'
function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block text-xs text-muted-foreground">
      {label}
      {children}
    </label>
  )
}
export function SettingsDialog({
  onSaved,
  onImport,
  disabled,
}: {
  onSaved: () => Promise<void>
  onImport: (file: File) => Promise<void>
  disabled: boolean
}) {
  const [open, setOpen] = useState(false),
    [settings, setSettings] = useState<Settings>()
  const [tab, setTab] = useState<'models' | 'workspaces' | 'search' | 'data'>('models'),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const upload = useRef<HTMLInputElement>(null)
  async function show() {
    setOpen(true)
    setError('')
    setBusy(true)
    try {
      setSettings(await api<Settings>('/api/settings'))
    } catch (e) {
      setError(e instanceof Error ? e.message : '无法读取配置')
    } finally {
      setBusy(false)
    }
  }
  const patchModel = (index: number, patch: Partial<ModelSetting>) =>
    setSettings(
      (old) =>
        old && {
          ...old,
          models: {
            ...old.models,
            profiles: old.models.profiles.map((p, i) => (i === index ? { ...p, ...patch } : p)),
          },
        }
    )
  const patchWorkspace = (index: number, patch: Partial<WorkspaceSetting>) =>
    setSettings(
      (old) =>
        old && {
          ...old,
          workspaces: {
            ...old.workspaces,
            workspaces: old.workspaces.workspaces.map((w, i) =>
              i === index ? { ...w, ...patch } : w
            ),
          },
        }
    )
  const [testResult, setTestResult] = useState('')
  function patchSearch(patch: Partial<SearchSettings>) {
    setSettings((old) => old && { ...old, search: { ...old.search, ...patch } })
    setTestResult('')
  }
  async function testSearch() {
    if (!settings) return
    setBusy(true)
    try {
      const result = await api<{ message: string }>('/api/settings/search/test', settings.search)
      setTestResult(result.message)
    } catch (error) {
      setTestResult(error instanceof Error ? error.message : '连通性测试失败')
    } finally {
      setBusy(false)
    }
  }
  async function restore(file: File) {
    setBusy(true)
    setError('')
    try {
      await onImport(file)
      setOpen(false)
    } catch (error) {
      setError(error instanceof Error ? error.message : '导入会话失败')
    } finally {
      setBusy(false)
    }
  }
  async function save() {
    if (!settings || tab === 'data') return
    setBusy(true)
    setError('')
    try {
      setSettings(await api<Settings>('/api/settings/' + tab, settings[tab]))
      await onSaved()
      setOpen(false)
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败')
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Button
        size="icon-sm"
        className="aw-action"
        variant="ghost"
        title="设置"
        aria-label="设置"
        disabled={disabled}
        onClick={() => void show()}
      >
        <Settings2 size={17} />
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[88dvh] overflow-auto sm:max-w-3xl">
          <DialogTitle>工作台设置</DialogTitle>
          <DialogDescription>
            模型与工作区仅保存在本地服务。修改配置不会让既有会话继承新权限，正在运行或等待审批的任务须先结束。
          </DialogDescription>
          <div className="grid grid-cols-2 gap-1 rounded-xl bg-muted p-1 sm:grid-cols-4">
            <Button
              className="flex-1"
              variant={tab === 'models' ? 'secondary' : 'ghost'}
              onClick={() => setTab('models')}
            >
              模型供应商
            </Button>
            <Button
              className="flex-1"
              variant={tab === 'workspaces' ? 'secondary' : 'ghost'}
              onClick={() => setTab('workspaces')}
            >
              工作区
            </Button>
            <Button
              className="flex-1"
              variant={tab === 'search' ? 'secondary' : 'ghost'}
              onClick={() => {
                setTab('search')
                setTestResult('')
              }}
            >
              联网搜索
            </Button>
            <Button
              className="flex-1"
              variant={tab === 'data' ? 'secondary' : 'ghost'}
              onClick={() => setTab('data')}
            >
              会话备份
            </Button>
          </div>
          {error && (
            <p role="alert" className="rounded-lg bg-muted p-3 text-sm text-error">
              {error}
            </p>
          )}
          {settings && tab === 'models' && (
            <>
              <p className="text-xs leading-relaxed text-muted-foreground">
                只填写 API Key 环境变量名称，例如 OPENAI_API_KEY；实际密钥应在服务端 .env
                中设置。设置保存后立即生效，无需刷新模型凭据。
              </p>
              <Field label="默认模型">
                <select
                  className={inputClass}
                  aria-label="默认模型"
                  value={settings.models.default}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      models: { ...settings.models, default: e.target.value },
                    })
                  }
                >
                  {settings.models.profiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label || p.id}
                    </option>
                  ))}
                </select>
              </Field>
              {settings.models.profiles.map((profile, index) => (
                <section key={index} className="aw-surface p-4">
                  <div className="mb-3 flex items-center justify-between">
                    <h3 className="text-sm font-semibold">
                      {profile.label || '模型 ' + (index + 1)}
                    </h3>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={'移除模型 ' + (index + 1)}
                      disabled={settings.models.profiles.length < 2}
                      onClick={() => {
                        const profiles = settings.models.profiles.filter((_, i) => i !== index)
                        setSettings({
                          ...settings,
                          models: {
                            default: profiles.some((p) => p.id === settings.models.default)
                              ? settings.models.default
                              : profiles[0].id,
                            profiles,
                          },
                        })
                      }}
                    >
                      <Trash2 size={15} />
                    </Button>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="配置 ID">
                      <input
                        aria-label={'模型 ID ' + (index + 1)}
                        className={inputClass}
                        value={profile.id}
                        onChange={(e) => {
                          const id = e.target.value
                          setSettings({
                            ...settings,
                            models: {
                              default:
                                settings.models.default === profile.id
                                  ? id
                                  : settings.models.default,
                              profiles: settings.models.profiles.map((p, i) =>
                                i === index ? { ...p, id } : p
                              ),
                            },
                          })
                        }}
                      />
                    </Field>
                    <Field label="显示名称">
                      <input
                        aria-label={'模型名称 ' + (index + 1)}
                        className={inputClass}
                        value={profile.label}
                        onChange={(e) => patchModel(index, { label: e.target.value })}
                      />
                    </Field>
                    <Field label="Provider">
                      <select
                        aria-label={'Provider ' + (index + 1)}
                        className={inputClass}
                        value={profile.provider}
                        onChange={(e) =>
                          patchModel(index, {
                            provider: e.target.value as ModelSetting['provider'],
                            reasoning: undefined,
                          })
                        }
                      >
                        {['openai', 'openai-responses', 'anthropic', 'google', 'compatible'].map(
                          (p) => (
                            <option key={p}>{p}</option>
                          )
                        )}
                      </select>
                    </Field>
                    <Field label="模型标识">
                      <input
                        aria-label={'模型标识 ' + (index + 1)}
                        className={inputClass}
                        value={profile.model}
                        onChange={(e) => patchModel(index, { model: e.target.value })}
                      />
                    </Field>
                    <Field label="Base URL（可选）">
                      <input
                        className={inputClass}
                        value={profile.baseURL ?? ''}
                        placeholder="https://api.example.com/v1"
                        onChange={(e) =>
                          patchModel(index, { baseURL: e.target.value || undefined })
                        }
                      />
                    </Field>
                    <Field label="API Key 环境变量（可选）">
                      <input
                        className={inputClass}
                        value={profile.apiKeyEnv ?? ''}
                        placeholder="OPENAI_API_KEY"
                        onChange={(e) =>
                          patchModel(index, { apiKeyEnv: e.target.value || undefined })
                        }
                      />
                    </Field>
                    <Field label="上下文窗口（Token）">
                      <input
                        type="number"
                        min={1024}
                        className={inputClass}
                        value={profile.contextWindow ?? ''}
                        onChange={(e) =>
                          patchModel(index, {
                            contextWindow: e.target.value ? Number(e.target.value) : undefined,
                          })
                        }
                      />
                    </Field>
                    <label className="flex items-center gap-2 self-center text-sm">
                      <input
                        type="checkbox"
                        checked={profile.supportsImages ?? false}
                        onChange={(e) => patchModel(index, { supportsImages: e.target.checked })}
                      />
                      模型支持图片输入
                    </label>
                    <Field label="推理能力（确认模型支持后启用）">
                      <select
                        aria-label={'推理协议 ' + (index + 1)}
                        className={inputClass}
                        value={profile.reasoning?.style ?? ''}
                        onChange={(e) =>
                          patchModel(index, {
                            reasoning:
                              e.target.value === 'deepseek'
                                ? { style: 'deepseek', levels: ['none', 'high', 'max'] }
                                : e.target.value === 'sdk'
                                  ? { style: 'sdk', levels: ['low', 'medium', 'high'] }
                                  : undefined,
                          })
                        }
                      >
                        <option value="">未声明 / 使用模型默认</option>
                        <option value="sdk">AI SDK 标准推理档位</option>
                        {profile.provider === 'compatible' && (
                          <option value="deepseek">DeepSeek thinking API</option>
                        )}
                      </select>
                    </Field>
                    {profile.reasoning && (
                      <fieldset className="space-y-2 text-xs">
                        <legend>模型实际支持的推理档位</legend>
                        <div className="flex flex-wrap gap-2">
                          {reasoningEffortSchema.options
                            .filter(
                              (level) =>
                                profile.reasoning?.style !== 'deepseek' ||
                                ['none', 'high', 'max'].includes(level)
                            )
                            .map((level) => (
                              <label key={level} className="flex items-center gap-1">
                                <input
                                  type="checkbox"
                                  checked={profile.reasoning!.levels.includes(level)}
                                  disabled={
                                    profile.reasoning!.levels.length === 1 &&
                                    profile.reasoning!.levels.includes(level)
                                  }
                                  onChange={(event) =>
                                    patchModel(index, {
                                      reasoning: {
                                        ...profile.reasoning!,
                                        levels: event.target.checked
                                          ? [...profile.reasoning!.levels, level]
                                          : profile.reasoning!.levels.filter((v) => v !== level),
                                      },
                                    })
                                  }
                                />
                                {level === 'none' ? '关闭' : level}
                              </label>
                            ))}
                        </div>
                      </fieldset>
                    )}
                  </div>
                </section>
              ))}
              <Button
                variant="outline"
                onClick={() => {
                  const id = 'model-' + crypto.randomUUID().slice(0, 8),
                    profiles = [
                      ...settings.models.profiles,
                      {
                        id,
                        label: '新模型',
                        provider: 'openai' as const,
                        model: '',
                        apiKeyEnv: 'OPENAI_API_KEY',
                      },
                    ]
                  setSettings({
                    ...settings,
                    models: { default: settings.models.default || id, profiles },
                  })
                }}
              >
                <Plus size={16} />
                添加模型
              </Button>
            </>
          )}
          {settings && tab === 'workspaces' && (
            <>
              <p className="text-xs leading-relaxed text-muted-foreground">
                默认普通聊天不访问宿主文件。添加项目目录须明确选择只读或编辑模式。命令仅允许在经过信任的固定配置中登记，前端不执行命令。
              </p>
              <Field label="默认工作区">
                <select
                  className={inputClass}
                  aria-label="默认工作区"
                  value={settings.workspaces.default}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      workspaces: { ...settings.workspaces, default: e.target.value },
                    })
                  }
                >
                  {settings.workspaces.workspaces.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.label}
                    </option>
                  ))}
                </select>
              </Field>
              {settings.workspaces.workspaces.map((workspace, index) => (
                <section key={index} className="aw-surface p-4">
                  <div className="mb-3 flex items-center justify-between">
                    <h3 className="text-sm font-semibold">{workspace.label}</h3>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={'移除工作区 ' + (index + 1)}
                      disabled={settings.workspaces.workspaces.length < 2}
                      onClick={() => {
                        const workspaces = settings.workspaces.workspaces.filter(
                          (_, i) => i !== index
                        )
                        setSettings({
                          ...settings,
                          workspaces: {
                            default: workspaces.some((w) => w.id === settings.workspaces.default)
                              ? settings.workspaces.default
                              : workspaces[0].id,
                            workspaces,
                          },
                        })
                      }}
                    >
                      <Trash2 size={15} />
                    </Button>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="工作区 ID">
                      <input
                        aria-label={'工作区 ID ' + (index + 1)}
                        className={inputClass}
                        value={workspace.id}
                        onChange={(e) => {
                          const id = e.target.value
                          setSettings({
                            ...settings,
                            workspaces: {
                              default:
                                settings.workspaces.default === workspace.id
                                  ? id
                                  : settings.workspaces.default,
                              workspaces: settings.workspaces.workspaces.map((w, i) =>
                                i === index ? { ...w, id } : w
                              ),
                            },
                          })
                        }}
                      />
                    </Field>
                    <Field label="名称">
                      <input
                        aria-label={'工作区名称 ' + (index + 1)}
                        className={inputClass}
                        value={workspace.label}
                        onChange={(e) => patchWorkspace(index, { label: e.target.value })}
                      />
                    </Field>
                    <Field label="访问模式">
                      <select
                        aria-label={'工作区模式 ' + (index + 1)}
                        className={inputClass}
                        value={workspace.mode}
                        onChange={(e) => {
                          const mode = e.target.value as WorkspaceSetting['mode']
                          patchWorkspace(index, {
                            mode,
                            ...(mode === 'off' ? { root: undefined } : {}),
                            ...(mode !== 'edit'
                              ? { trustCommands: false, commands: undefined }
                              : {}),
                          })
                        }}
                      >
                        <option value="off">普通聊天</option>
                        <option value="read-only">只读</option>
                        <option value="edit">编辑（写入需批准）</option>
                      </select>
                    </Field>
                    <Field label="宿主项目绝对路径">
                      <input
                        aria-label={'工作区路径 ' + (index + 1)}
                        disabled={workspace.mode === 'off'}
                        className={inputClass}
                        value={workspace.root ?? ''}
                        onChange={(e) =>
                          patchWorkspace(index, { root: e.target.value || undefined })
                        }
                      />
                    </Field>
                  </div>
                  {Object.keys(workspace.commands ?? {}).length > 0 && (
                    <p className="mt-3 text-xs text-muted-foreground">
                      固定命令：{Object.keys(workspace.commands!).join('、')} ·{' '}
                      {workspace.isolation === 'trusted' ? '宿主信任模式' : 'Bubblewrap 隔离'}
                      （仅本地配置文件可管理）
                    </p>
                  )}
                </section>
              ))}
              <Button
                variant="outline"
                onClick={() => {
                  const id = 'project-' + crypto.randomUUID().slice(0, 8)
                  setSettings({
                    ...settings,
                    workspaces: {
                      ...settings.workspaces,
                      workspaces: [
                        ...settings.workspaces.workspaces,
                        { id, label: '新项目', mode: 'read-only' },
                      ],
                    },
                  })
                }}
              >
                <Plus size={16} />
                添加工作区
              </Button>
            </>
          )}
          {settings && tab === 'search' && (
            <section className="space-y-3">
              <p className="text-xs text-muted-foreground">
                每轮只选择一个搜索服务。原生搜索在模型服务商执行，选择即授权允许在启用的消息中搜索；若策略要求单次审批则禁止原生工具。已启用的消息默认允许受保护的内置网页读取和已配置的独立搜索；明确
                ask/deny
                和受限路径策略仍优先。关闭联网时不注册内置联网工具。密钥只在服务端环境变量中配置。
              </p>
              <Field label="搜索服务">
                <select
                  className={inputClass}
                  aria-label="搜索服务"
                  value={settings.search.provider}
                  onChange={(e) => {
                    const provider = e.target.value as SearchSettings['provider']
                    patchSearch({
                      provider,
                      endpoint:
                        provider === 'searxng'
                          ? settings.search.endpoint || 'http://localhost:8080'
                          : undefined,
                      apiKeyEnv: provider === 'tavily' ? 'TAVILY_API_KEY' : undefined,
                    })
                  }}
                >
                  <option value="none">未配置</option>
                  <option value="native">模型原生搜索</option>
                  <option value="tavily">Tavily</option>
                  <option value="searxng">SearXNG</option>
                </select>
              </Field>
              <Field label="默认搜索模式">
                <select
                  className={inputClass}
                  aria-label="默认搜索模式"
                  value={settings.search.mode}
                  onChange={(e) => patchSearch({ mode: e.target.value as SearchSettings['mode'] })}
                >
                  <option value="auto">自动</option>
                  <option value="on">开启</option>
                  <option value="off">关闭</option>
                </select>
              </Field>
              {settings.search.provider === 'searxng' && (
                <Field label="SearXNG 服务地址">
                  <input
                    className={inputClass}
                    aria-label="SearXNG 服务地址"
                    value={settings.search.endpoint || ''}
                    onChange={(e) => patchSearch({ endpoint: e.target.value })}
                  />
                </Field>
              )}
              {settings.search.provider === 'tavily' && (
                <Field label="Tavily 密钥环境变量名">
                  <input
                    className={inputClass}
                    aria-label="Tavily 密钥环境变量名"
                    value={settings.search.apiKeyEnv || ''}
                    onChange={(e) => patchSearch({ apiKeyEnv: e.target.value })}
                  />
                </Field>
              )}
              <Button
                variant="outline"
                disabled={busy || settings.search.provider === 'none'}
                onClick={() => void testSearch()}
              >
                测试连接
              </Button>
              {testResult && (
                <p aria-live="polite" className="text-xs text-muted-foreground">
                  {testResult}
                </p>
              )}
            </section>
          )}
          {tab === 'data' && (
            <section className="aw-surface space-y-3 p-4">
              <h3 className="text-sm font-medium">导入 JSON 会话备份</h3>
              <p className="text-xs leading-relaxed text-muted-foreground">
                历史会话菜单可以导出 JSON 或 Markdown。这里只恢复本应用导出的纯文本 JSON
                到独立的新会话，不恢复审批、附件、工具账本或外部副作用。
              </p>
              <input
                ref={upload}
                type="file"
                accept=".json,application/json"
                aria-label="导入会话文件"
                hidden
                onChange={(event) => {
                  const file = event.target.files?.[0]
                  event.target.value = ''
                  if (file) void restore(file)
                }}
              />
              <Button
                variant="outline"
                disabled={busy || disabled}
                onClick={() => upload.current?.click()}
              >
                <FileUp size={16} />
                导入会话备份
              </Button>
            </section>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              {tab === 'data' ? '关闭' : '取消'}
            </Button>
            {tab !== 'data' && (
              <Button disabled={!settings || busy} onClick={() => void save()}>
                {busy ? '处理中…' : '保存设置'}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
