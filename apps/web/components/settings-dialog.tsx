import type { BrowserReminderState } from '../hooks/use-session-activity.ts'
import { Label } from './ui/label.tsx'
import { SelectField, SelectOption } from './ui/select-field.tsx'
import { Textarea } from './ui/textarea.tsx'
import { Checkbox } from './ui/checkbox.tsx'
import { Input } from './ui/input.tsx'
import {
  cloneElement,
  useId,
  useRef,
  useState,
  useEffect,
  type ReactElement,
  type ReactNode,
} from 'react'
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
import { Tabs, TabsList, TabsTrigger, TabsContent } from './ui/tabs.tsx'
import { Tooltip } from './ui/tooltip.tsx'
import { ModelDiagnostics } from './model-diagnostics.tsx'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from './ui/dialog.tsx'

const inputClass = 'mt-1'
function Field({
  label,
  help,
  children,
}: {
  label: string
  help?: string
  children: ReactElement<{ id?: string; 'aria-describedby'?: string }>
}) {
  const generatedId = useId()
  const id = children.props.id ?? generatedId
  const description = [children.props['aria-describedby'], help ? id + '-help' : undefined]
    .filter(Boolean)
    .join(' ')
  return (
    <div className="block text-xs text-foreground">
      <Label htmlFor={id} className="block text-xs font-medium">
        {label}
      </Label>
      {cloneElement(children, { id, 'aria-describedby': description || undefined })}
      {help && (
        <p id={id + '-help'} className="mt-1 leading-relaxed text-muted-foreground">
          {help}
        </p>
      )}
    </div>
  )
}
const categories = [
  ['models', '模型供应商'],
  ['workspaces', '工作区与权限'],
  ['search', '工具与扩展'],
  ['presets', 'Agent 预设'],
  ['context', '上下文'],
  ['appearance', '外观'],
  ['data', '会话数据'],
] as const
type SettingsTab = (typeof categories)[number][0]
export function SettingsDialog({
  onSaved,
  browserReminder,
  onToggleReminder,
  onImport,
  disabled,
  appearance,
  appearanceOpen,
  onAppearanceClose,
  onAppearanceStart,
  onArchive,
  request,
  requestTab,
  onRequestHandled,
}: {
  browserReminder: BrowserReminderState
  onToggleReminder: () => Promise<void>
  onSaved: () => Promise<void>
  onImport: (file: File) => Promise<void>
  disabled: boolean
  appearance: ReactNode
  appearanceOpen: boolean
  onAppearanceClose: () => void
  onAppearanceStart: () => void
  onArchive: () => void
  request?: number
  requestTab?: 'context' | 'models'
  onRequestHandled?: () => void
}) {
  const [open, setOpen] = useState(false),
    [settings, setSettings] = useState<Settings>()
  const [savedSettings, setSavedSettings] = useState<Settings>()
  const [diagnosticProfile, setDiagnosticProfile] = useState<ModelSetting>()
  const [tab, setTab] = useState<SettingsTab>('models'),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  useEffect(() => {
    if (appearanceOpen) {
      setTab('appearance')
      setOpen(true)
    } else if (tab === 'appearance') setOpen(false)
  }, [appearanceOpen])
  const [wide, setWide] = useState(() => matchMedia('(min-width: 640px)').matches)
  useEffect(() => {
    const media = matchMedia('(min-width: 640px)')
    const change = () => setWide(media.matches)
    media.addEventListener('change', change)
    return () => media.removeEventListener('change', change)
  }, [])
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
    if (next === 'search') setTestResult('')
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
      setTab(requestTab ?? 'models')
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
          <Tabs
            value={tab}
            onValueChange={(next) => selectTab(next as SettingsTab)}
            orientation={wide ? 'vertical' : 'horizontal'}
            activationMode="manual"
            className="min-h-0 flex-1 gap-4 sm:flex-row"
          >
            <TabsList
              aria-label="设置分类"
              className="grid h-auto w-full shrink-0 grid-cols-3 gap-1 bg-transparent p-0 sm:flex sm:w-44 sm:flex-col"
            >
              {categories.map(([id, label]) => (
                <TabsTrigger
                  key={id}
                  value={id}
                  disabled={busy}
                  className="h-8 min-w-0 justify-center px-1.5 text-xs data-[state=active]:bg-secondary data-[state=active]:text-secondary-foreground data-[state=active]:shadow-none sm:w-full sm:justify-start sm:px-3 sm:text-sm"
                >
                  {label}
                </TabsTrigger>
              ))}
            </TabsList>
            <TabsContent
              key={tab}
              value={tab}
              className="min-h-0 min-w-0 space-y-4 overflow-y-auto pr-1 focus-visible:ring-2 focus-visible:ring-ring sm:px-2"
              aria-busy={busy}
            >
              {busy && !settings && tab !== 'appearance' && (
                <p role="status" className="text-sm text-muted-foreground">
                  正在读取设置…
                </p>
              )}
              {tab === 'appearance' && appearance}
              {error && (
                <p role="alert" className="rounded-lg bg-muted p-3 text-sm text-error">
                  {error}
                </p>
              )}
              {settings && tab === 'context' && (
                <section className="space-y-3 rounded-lg border p-4">
                  <h3 className="font-medium">新轮自动压缩</h3>
                  <label className="flex items-center gap-2 text-sm">
                    <Checkbox
                      checked={settings.context.autoCompact}
                      onCheckedChange={(value) =>
                        setSettings({ ...settings, context: { autoCompact: value === true } })
                      }
                    />
                    启用自动压缩（默认关闭）
                  </label>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    新建运行时，当已提交历史及新输入接近本地字符预算（80%），仅在可安全减至预算以内时，
                    自动投影已完成早期长助手回答。不是 LLM 摘要，不发模型请求、不删除原始聊天记录。
                    用户原文、最新完整轮、工具、签名、证据、审批及执行账本保持不变。
                  </p>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    普通对话没有归档读取工具，省略部分需查看原聊天或由用户重新提供。关闭仅停止新自动尝试；
                    若要恢复已保存的派生投影，请在运行详情 → 上下文选择“使用完整历史”。
                  </p>
                </section>
              )}
              {settings && tab === 'presets' && (
                <section className="space-y-3">
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    预设仅用于新会话；工具与技能可进一步限制，不会绕过启动权限、工作区和审批。已有会话绑定旧配置，变更后可能只读。
                  </p>
                  <Field label="预设">
                    <SelectField
                      aria-label="编辑 Agent 预设"
                      className={inputClass}
                      value={presetId}
                      onValueChange={(nextValue) => setPresetId(nextValue as PresetId)}
                    >
                      {settings.presetOptions?.map((p) => (
                        <SelectOption key={p.id} value={p.id}>
                          {p.name}
                        </SelectOption>
                      ))}
                    </SelectField>
                  </Field>
                  <Field label="提示词">
                    <Textarea
                      aria-label="预设提示词"
                      className="mt-1 min-h-24"
                      maxLength={8000}
                      value={settings.presets?.[presetId]?.prompt ?? ''}
                      onChange={(e) =>
                        patchPreset(presetId, { prompt: e.target.value || undefined })
                      }
                    />
                  </Field>
                  <Field label="首选模型">
                    <SelectField
                      aria-label="预设首选模型"
                      className={inputClass}
                      value={settings.presets?.[presetId]?.profile ?? ''}
                      onValueChange={(nextValue) =>
                        patchPreset(presetId, { profile: nextValue || undefined })
                      }
                    >
                      <SelectOption value="">继承默认模型</SelectOption>
                      {settings.models.profiles.map((m) => (
                        <SelectOption key={m.id} value={m.id}>
                          {m.label}
                        </SelectOption>
                      ))}
                    </SelectField>
                  </Field>
                  {(['skills', 'tools'] as const).map((field) => (
                    <div className="space-y-1" key={field}>
                      <label className="flex items-center gap-2 text-sm">
                        <Checkbox
                          checked={settings.presets?.[presetId]?.[field] !== undefined}
                          onCheckedChange={(checked) =>
                            patchPreset(presetId, { [field]: checked === true ? [] : undefined })
                          }
                        />
                        限制 {field === 'skills' ? 'Skills' : '工具'}（空名单表示禁用）
                      </label>
                      {settings.presets?.[presetId]?.[field] !== undefined && (
                        <Field label="每行一个已注册名称">
                          <Textarea
                            className="mt-1 min-h-16"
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
                  <div className="grid gap-3 sm:grid-cols-2">
                    {(
                      [
                        ['steps', '最大步骤', 1, 32],
                        ['output', '最大输出 Token', 64, 1000000],
                        ['tokens', '运行 Token 预算', 1, 10000000],
                        ['timeout', '超时（ms）', 1000, 900000],
                      ] as const
                    ).map(([field, label, min, max]) => (
                      <Field key={field} label={label}>
                        <Input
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
                    <SelectField
                      className={inputClass}
                      aria-label="默认模型"
                      value={settings.models.default}
                      onValueChange={(nextValue) =>
                        setSettings({
                          ...settings,
                          models: { ...settings.models, default: nextValue },
                        })
                      }
                    >
                      {settings.models.profiles.map((p) => (
                        <SelectOption key={p.id} value={p.id}>
                          {p.label || p.id}
                        </SelectOption>
                      ))}
                    </SelectField>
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
                          <Tooltip text={'移除模型 ' + (index + 1)}>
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
                          </Tooltip>
                        </div>
                      </div>
                      <div className="grid gap-3 sm:grid-cols-2">
                        <Field label="配置 ID">
                          <Input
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
                          <Input
                            aria-label={'模型名称 ' + (index + 1)}
                            className={inputClass}
                            value={profile.label}
                            onChange={(e) => patchModel(index, { label: e.target.value })}
                          />
                        </Field>
                        <Field label="Provider">
                          <SelectField
                            aria-label={'Provider ' + (index + 1)}
                            className={inputClass}
                            value={profile.provider}
                            onValueChange={(nextValue) =>
                              patchModel(index, {
                                provider: nextValue as ModelSetting['provider'],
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
                              <SelectOption value={p} key={p}>
                                {p}
                              </SelectOption>
                            ))}
                          </SelectField>
                        </Field>
                        <Field label="模型标识">
                          <Input
                            aria-label={'模型标识 ' + (index + 1)}
                            className={inputClass}
                            value={profile.model}
                            onChange={(e) => patchModel(index, { model: e.target.value })}
                          />
                        </Field>
                        <Field label="Base URL（可选）" help="留空使用供应商默认地址。">
                          <Input
                            className={inputClass}
                            value={profile.baseURL ?? ''}
                            placeholder="https://api.example.com/v1"
                            onChange={(e) =>
                              patchModel(index, { baseURL: e.target.value || undefined })
                            }
                          />
                        </Field>
                        <Field
                          label="API Key 环境变量（可选）"
                          help="仅填写环境变量名称，不填写实际密钥。"
                        >
                          <Input
                            className={inputClass}
                            value={profile.apiKeyEnv ?? ''}
                            placeholder="OPENAI_API_KEY"
                            onChange={(e) =>
                              patchModel(index, { apiKeyEnv: e.target.value || undefined })
                            }
                          />
                        </Field>
                        <Field label="上下文窗口（Token）" help="未声明时不猜测模型上下文大小。">
                          <Input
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
                          <Input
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
                          <Checkbox
                            checked={profile.maxOutputTokens === null}
                            onCheckedChange={(checked) =>
                              patchModel(index, {
                                maxOutputTokens: checked === true ? null : undefined,
                              })
                            }
                          />
                          使用 SDK / 供应商默认输出上限
                        </label>
                        <label className="flex items-center gap-2 self-center text-sm">
                          <Checkbox
                            checked={profile.supportsImages ?? false}
                            onCheckedChange={(checked) =>
                              patchModel(index, { supportsImages: checked === true })
                            }
                          />
                          模型支持图片输入
                        </label>
                        <Field label="推理能力（确认模型支持后启用）">
                          <SelectField
                            aria-label={'推理协议 ' + (index + 1)}
                            className={inputClass}
                            value={profile.reasoning?.style ?? ''}
                            onValueChange={(nextValue) =>
                              patchModel(index, {
                                reasoning:
                                  nextValue === 'deepseek'
                                    ? { style: 'deepseek', levels: ['none', 'high', 'max'] }
                                    : nextValue === 'sdk'
                                      ? { style: 'sdk', levels: ['low', 'medium', 'high'] }
                                      : undefined,
                              })
                            }
                          >
                            <SelectOption value="">未声明 / 使用模型默认</SelectOption>
                            <SelectOption value="sdk">AI SDK 标准推理档位</SelectOption>
                            {profile.provider === 'compatible' && (
                              <SelectOption value="deepseek">DeepSeek thinking API</SelectOption>
                            )}
                          </SelectField>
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
                                    <Checkbox
                                      checked={profile.reasoning!.levels.includes(level)}
                                      disabled={
                                        profile.reasoning!.levels.length === 1 &&
                                        profile.reasoning!.levels.includes(level)
                                      }
                                      onCheckedChange={(checked) =>
                                        patchModel(index, {
                                          reasoning: {
                                            ...profile.reasoning!,
                                            levels:
                                              checked === true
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
                    <SelectField
                      className={inputClass}
                      aria-label="默认工作区"
                      value={settings.workspaces.default}
                      onValueChange={(nextValue) =>
                        setSettings({
                          ...settings,
                          workspaces: { ...settings.workspaces, default: nextValue },
                        })
                      }
                    >
                      {settings.workspaces.workspaces.map((w) => (
                        <SelectOption key={w.id} value={w.id}>
                          {w.label}
                        </SelectOption>
                      ))}
                    </SelectField>
                  </Field>
                  {settings.workspaces.workspaces.map((workspace, index) => (
                    <section key={index} className="aw-surface p-4">
                      <div className="mb-3 flex items-center justify-between">
                        <h3 className="text-sm font-semibold">{workspace.label}</h3>
                        <Tooltip text={'移除工作区 ' + (index + 1)}>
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
                        </Tooltip>
                      </div>
                      <div className="grid gap-3 sm:grid-cols-2">
                        <Field label="工作区 ID">
                          <Input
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
                          <Input
                            aria-label={'工作区名称 ' + (index + 1)}
                            className={inputClass}
                            value={workspace.label}
                            onChange={(e) => patchWorkspace(index, { label: e.target.value })}
                          />
                        </Field>
                        <Field label="访问模式">
                          <SelectField
                            aria-label={'工作区模式 ' + (index + 1)}
                            className={inputClass}
                            value={workspace.mode}
                            onValueChange={(nextValue) => {
                              const mode = nextValue as WorkspaceSetting['mode']
                              patchWorkspace(index, {
                                mode,
                                ...(mode === 'off' ? { root: undefined } : {}),
                                ...(mode !== 'edit'
                                  ? { trustCommands: false, commands: undefined }
                                  : {}),
                              })
                            }}
                          >
                            <SelectOption value="off">普通聊天</SelectOption>
                            <SelectOption value="read-only">只读</SelectOption>
                            <SelectOption value="edit">编辑（写入需批准）</SelectOption>
                          </SelectField>
                        </Field>
                        <Field label="宿主项目绝对路径" help="仅在明确选择只读或编辑模式时可设置。">
                          <Input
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
                    <SelectField
                      className={inputClass}
                      aria-label="搜索服务"
                      value={settings.search.provider}
                      onValueChange={(nextValue) =>
                        patchSearch({ provider: nextValue as SearchSettings['provider'] })
                      }
                    >
                      <SelectOption value="none">不启用原生搜索</SelectOption>
                      <SelectOption value="native">模型原生搜索</SelectOption>
                    </SelectField>
                  </Field>
                  <Field label="默认搜索模式">
                    <SelectField
                      className={inputClass}
                      aria-label="默认搜索模式"
                      value={settings.search.mode}
                      onValueChange={(nextValue) =>
                        patchSearch({ mode: nextValue as SearchSettings['mode'] })
                      }
                    >
                      <SelectOption value="auto">自动</SelectOption>
                      <SelectOption value="on">开启</SelectOption>
                      <SelectOption value="off">关闭</SelectOption>
                    </SelectField>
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
                  <section className="rounded-lg border p-3 space-y-2">
                    <h3 className="font-medium text-sm">浏览器提醒</h3>
                    <p className="text-xs text-muted-foreground">
                      页面打开时接收通用会话状态提醒，关闭后不保证送达。不会包含会话名称或内容。
                    </p>
                    {browserReminder === 'denied' && (
                      <p className="text-xs text-muted-foreground">
                        浏览器已拒绝，仍使用页面内提醒。
                      </p>
                    )}
                    {browserReminder === 'unsupported' && (
                      <p className="text-xs text-muted-foreground">
                        当前浏览器不支持，仍使用页面内提醒。
                      </p>
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={browserReminder === 'unsupported'}
                      onClick={() => void onToggleReminder()}
                    >
                      {browserReminder === 'enabled'
                        ? '关闭浏览器提醒'
                        : browserReminder === 'denied'
                          ? '检查浏览器权限'
                          : '启用浏览器提醒'}
                    </Button>
                  </section>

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
            </TabsContent>
          </Tabs>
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
