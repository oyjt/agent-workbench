import { useRef, useState, useEffect, type ReactNode } from 'react'
import { FileUp, Plus, Settings2, Trash2 } from 'lucide-react'
import {
  type ModelSetting,
  type PresetCustomization,
  type PresetId,
  reasoningEffortSchema,
  type Settings,
  type WorkspaceSetting,
} from '@agent-workbench/protocol/api'
import type { SearchSettings } from '@agent-workbench/protocol/search'
import { api } from '../lib/api.ts'
import { Button } from './ui/button.tsx'
import { ModelDiagnostics } from './model-diagnostics.tsx'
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
  appearance,
  appearanceOpen,
  onAppearanceClose,
  onAppearanceStart,
  onArchive,
  request,
  onRequestHandled,
}: {
  onSaved: () => Promise<void>
  onImport: (file: File) => Promise<void>
  disabled: boolean
  appearance: ReactNode
  appearanceOpen: boolean
  onAppearanceClose: () => void
  onAppearanceStart: () => void
  onArchive: () => void
  request?: number
  onRequestHandled?: () => void
}) {
  const [open, setOpen] = useState(false),
    [settings, setSettings] = useState<Settings>()
  const [savedSettings, setSavedSettings] = useState<Settings>()
  const [diagnosticProfile, setDiagnosticProfile] = useState<ModelSetting>()
  const [tab, setTab] = useState<
      'models' | 'workspaces' | 'search' | 'presets' | 'data' | 'appearance'
    >('models'),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  useEffect(() => {
    if (appearanceOpen) {
      setTab('appearance')
      setOpen(true)
    } else if (tab === 'appearance') setOpen(false)
  }, [appearanceOpen])
  const close = () => {
    setOpen(false)
    setDiagnosticProfile(undefined)
    onAppearanceClose()
  }
  const selectTab = (next: typeof tab) => {
    if (next === 'appearance') {
      onAppearanceStart()
    } else if (tab === 'appearance') {
      onAppearanceClose()
      void show()
    }
    setTab(next)
  }
  const upload = useRef<HTMLInputElement>(null)
  async function show() {
    setOpen(true)
    setError('')
    setBusy(true)
    try {
      const next = await api<Settings>('/api/settings')
      setSettings(next)
      setSavedSettings(next)
      setPresetId((id) =>
        next.presetOptions?.some((p) => p.id === id)
          ? id
          : (next.presetOptions?.[0]?.id ?? 'general')
      )
    } catch (e) {
      setError(e instanceof Error ? e.message : '无法读取配置')
    } finally {
      setBusy(false)
    }
  }
  const handledRequest = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (request === undefined || handledRequest.current === request) return
    handledRequest.current = request
    onRequestHandled?.()
    if (!disabled) {
      setTab('models')
      void show()
    }
  }, [request])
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
  const [presetId, setPresetId] = useState<PresetId>('general')
  const patchPreset = (id: PresetId, patch: Partial<PresetCustomization>) =>
    setSettings(
      (old) =>
        old && { ...old, presets: { ...old.presets, [id]: { ...old.presets?.[id], ...patch } } }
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
    if (!settings || tab === 'data' || tab === 'appearance') return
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
        size="sm"
        className="aw-action flex-1 justify-start"
        variant="ghost"
        title="设置"
        aria-label="设置"
        onClick={() => void show()}
      >
        <Settings2 size={17} /> 设置
      </Button>
      <Dialog
        open={open}
        onOpenChange={(v) => {
          if (!v) close()
          else setOpen(v)
        }}
      >
        <DialogContent className="flex h-[min(650px,92dvh)] max-h-[92dvh] flex-col overflow-hidden sm:max-w-[880px]">
          <DialogTitle>工作台设置</DialogTitle>
          <DialogDescription className="sr-only">
            修改模型与工作区设置不会改变已有会话权限。
          </DialogDescription>
          <div className="flex min-h-0 flex-1 flex-col gap-4 sm:flex-row">
            <div className="flex flex-wrap gap-1 sm:flex-col sm:w-44 sm:shrink-0">
              <Button
                className="justify-start"
                variant={tab === 'models' ? 'secondary' : 'ghost'}
                onClick={() => selectTab('models')}
              >
                模型供应商
              </Button>
              <Button
                className="justify-start"
                variant={tab === 'workspaces' ? 'secondary' : 'ghost'}
                onClick={() => selectTab('workspaces')}
              >
                工作区与权限
              </Button>
              <Button
                className="justify-start"
                variant={tab === 'search' ? 'secondary' : 'ghost'}
                onClick={() => {
                  selectTab('search')
                  setTestResult('')
                }}
              >
                工具与扩展
              </Button>
              <Button
                className="justify-start"
                variant={tab === 'presets' ? 'secondary' : 'ghost'}
                onClick={() => selectTab('presets')}
              >
                Agent 预设
              </Button>
              <Button
                className="justify-start"
                variant={tab === 'appearance' ? 'secondary' : 'ghost'}
                onClick={() => selectTab('appearance')}
              >
                外观
              </Button>
              <Button
                className="justify-start"
                variant={tab === 'data' ? 'secondary' : 'ghost'}
                onClick={() => selectTab('data')}
              >
                会话数据
              </Button>
            </div>
            <div className="min-h-0 min-w-0 flex-1 space-y-4 overflow-auto sm:px-2">
              {tab === 'appearance' && appearance}
              {error && (
                <p role="alert" className="rounded-lg bg-muted p-3 text-sm text-error">
                  {error}
                </p>
              )}
              {settings && tab === 'presets' && (
                <section className="space-y-3">
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    预设仅用于新会话；工具与技能可进一步限制，不会绕过启动权限、工作区和审批。已有会话绑定旧配置，变更后可能只读。
                  </p>
                  <Field label="预设">
                    <select
                      aria-label="编辑 Agent 预设"
                      className={inputClass}
                      value={presetId}
                      onChange={(e) => setPresetId(e.target.value as PresetId)}
                    >
                      {settings.presetOptions?.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="提示词">
                    <textarea
                      aria-label="预设提示词"
                      className="aw-field mt-1 min-h-24"
                      maxLength={8000}
                      value={settings.presets?.[presetId]?.prompt ?? ''}
                      onChange={(e) =>
                        patchPreset(presetId, { prompt: e.target.value || undefined })
                      }
                    />
                  </Field>
                  <Field label="首选模型">
                    <select
                      aria-label="预设首选模型"
                      className={inputClass}
                      value={settings.presets?.[presetId]?.profile ?? ''}
                      onChange={(e) =>
                        patchPreset(presetId, { profile: e.target.value || undefined })
                      }
                    >
                      <option value="">继承默认模型</option>
                      {settings.models.profiles.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label}
                        </option>
                      ))}
                    </select>
                  </Field>
                  {(['skills', 'tools'] as const).map((field) => (
                    <div className="space-y-1" key={field}>
                      <label className="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          checked={settings.presets?.[presetId]?.[field] !== undefined}
                          onChange={(e) =>
                            patchPreset(presetId, { [field]: e.target.checked ? [] : undefined })
                          }
                        />
                        限制 {field === 'skills' ? 'Skills' : '工具'}（空名单表示禁用）
                      </label>
                      {settings.presets?.[presetId]?.[field] !== undefined && (
                        <Field label="每行一个已注册名称">
                          <textarea
                            className="aw-field mt-1 min-h-16"
                            aria-label={field === 'skills' ? '预设 Skills 名单' : '预设工具名单'}
                            key={presetId + field}
                            defaultValue={settings.presets[presetId]?.[field]?.join('\n')}
                            onChange={(e) =>
                              patchPreset(presetId, {
                                [field]: [...new Set(e.target.value.split(/\s+/).filter(Boolean))],
                              })
                            }
                          />
                        </Field>
                      )}
                    </div>
                  ))}
                  <div className="grid grid-cols-2 gap-3">
                    {(
                      [
                        ['steps', '最大步骤', 1, 32],
                        ['output', '最大输出 Token', 64, 1000000],
                        ['tokens', '运行 Token 预算', 1, 10000000],
                        ['timeout', '超时（ms）', 1000, 900000],
                      ] as const
                    ).map(([field, label, min, max]) => (
                      <Field key={field} label={label}>
                        <input
                          aria-label={'预设' + label}
                          type="number"
                          min={min}
                          max={max}
                          className={inputClass}
                          placeholder="继承上限"
                          value={settings.presets?.[presetId]?.[field] ?? ''}
                          onChange={(e) =>
                            patchPreset(presetId, {
                              [field]: e.target.value ? Number(e.target.value) : undefined,
                            })
                          }
                        />
                      </Field>
                    ))}
                  </div>
                </section>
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
                        <div className="flex items-center gap-2">
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={
                              busy ||
                              disabled ||
                              !savedSettings?.diagnosticRevision ||
                              JSON.stringify(
                                savedSettings.models.profiles.find((p) => p.id === profile.id)
                              ) !== JSON.stringify(profile)
                            }
                            title="仅测试已保存且未修改的配置"
                            onClick={() => setDiagnosticProfile(profile)}
                          >
                            能力诊断
                          </Button>
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label={'移除模型 ' + (index + 1)}
                            disabled={settings.models.profiles.length < 2}
                            onClick={() => {
                              const profiles = settings.models.profiles.filter(
                                (_, i) => i !== index
                              )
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
                            {[
                              'openai',
                              'openai-responses',
                              'anthropic',
                              'google',
                              'compatible',
                            ].map((p) => (
                              <option key={p}>{p}</option>
                            ))}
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
                        <Field label="最大输出 Token（单次请求）">
                          <input
                            type="number"
                            min={64}
                            max={1000000}
                            className={inputClass}
                            placeholder="继承全局（默认 32768）"
                            disabled={profile.maxOutputTokens === null}
                            value={profile.maxOutputTokens ?? ''}
                            onChange={(e) =>
                              patchModel(index, {
                                maxOutputTokens: e.target.value
                                  ? Number(e.target.value)
                                  : undefined,
                              })
                            }
                          />
                        </Field>
                        <label className="flex items-center gap-2 self-center text-sm">
                          <input
                            type="checkbox"
                            checked={profile.maxOutputTokens === null}
                            onChange={(e) =>
                              patchModel(index, {
                                maxOutputTokens: e.target.checked ? null : undefined,
                              })
                            }
                          />
                          使用 SDK / 供应商默认输出上限
                        </label>
                        <label className="flex items-center gap-2 self-center text-sm">
                          <input
                            type="checkbox"
                            checked={profile.supportsImages ?? false}
                            onChange={(e) =>
                              patchModel(index, { supportsImages: e.target.checked })
                            }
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
                                              : profile.reasoning!.levels.filter(
                                                  (v) => v !== level
                                                ),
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
                                default: workspaces.some(
                                  (w) => w.id === settings.workspaces.default
                                )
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
                    仅使用已知兼容的模型原生搜索。启用即授权在允许联网的消息中由供应商检索；
                    若策略要求单次审批或拒绝，原生搜索不会启用。关闭联网时也关闭内置网页读取。
                    无原生能力的模型仍可读取用户提供的公开网页。
                  </p>
                  <Field label="搜索服务">
                    <select
                      className={inputClass}
                      aria-label="搜索服务"
                      value={settings.search.provider}
                      onChange={(e) =>
                        patchSearch({ provider: e.target.value as SearchSettings['provider'] })
                      }
                    >
                      <option value="none">不启用原生搜索</option>
                      <option value="native">模型原生搜索</option>
                    </select>
                  </Field>
                  <Field label="默认搜索模式">
                    <select
                      className={inputClass}
                      aria-label="默认搜索模式"
                      value={settings.search.mode}
                      onChange={(e) =>
                        patchSearch({ mode: e.target.value as SearchSettings['mode'] })
                      }
                    >
                      <option value="auto">自动</option>
                      <option value="on">开启</option>
                      <option value="off">关闭</option>
                    </select>
                  </Field>
                  <Button
                    variant="outline"
                    disabled={busy || settings.search.provider === 'none'}
                    onClick={() => void testSearch()}
                  >
                    检查模型能力
                  </Button>
                  {testResult && (
                    <p aria-live="polite" className="text-xs text-muted-foreground">
                      {testResult}
                    </p>
                  )}
                </section>
              )}
              {tab === 'data' && (
                <>
                  <Button
                    variant="outline"
                    onClick={() => {
                      close()
                      onArchive()
                    }}
                  >
                    已归档会话
                  </Button>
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
                </>
              )}
              {tab !== 'appearance' && (
                <DialogFooter className="sticky bottom-0 z-10 border-t bg-card py-3">
                  <Button variant="outline" onClick={close}>
                    {tab === 'data' ? '关闭' : '取消'}
                  </Button>
                  {tab !== 'data' && (
                    <Button disabled={!settings || busy || disabled} onClick={() => void save()}>
                      {busy ? '处理中…' : '保存设置'}
                    </Button>
                  )}
                </DialogFooter>
              )}
            </div>
          </div>
        </DialogContent>
      </Dialog>
      {diagnosticProfile && savedSettings?.diagnosticRevision && (
        <ModelDiagnostics
          profile={diagnosticProfile}
          revision={savedSettings.diagnosticRevision}
          onClose={() => setDiagnosticProfile(undefined)}
        />
      )}
    </>
  )
}
