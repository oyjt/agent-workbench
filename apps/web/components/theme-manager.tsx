import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, Download, Monitor, Moon, Palette, Sun, Upload } from 'lucide-react'
import {
  builtInThemes,
  classicThemes,
  cssVariables,
  parseCustomTheme,
  resolveTheme,
  themeFamilies,
  tokenNames,
  type Theme,
  type ThemeMode,
} from '@agent-workbench/protocol/theme'
import { Button } from './ui/button.tsx'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from './ui/dialog.tsx'

type DisplayMode = ThemeMode | 'system'
type Appearance = { style: string; mode: DisplayMode }
const defaultAppearance: Appearance = { style: 'workbench', mode: 'system' }
const labels: Record<keyof Theme['tokens'], string> = {
  background: '背景',
  foreground: '正文',
  primary: '主色',
  primaryForeground: '主色前景',
  card: '卡片',
  accent: '强调',
  border: '边框',
  muted: '弱化背景',
  mutedForeground: '弱化文本',
  success: '成功',
  warning: '警告',
  error: '错误',
  sidebar: '侧栏',
  message: '消息',
  tool: '工具',
  code: '代码背景',
  codeForeground: '代码正文',
  diffAdd: '新增行',
  diffRemove: '删除行',
  syntaxKeyword: '语法关键字',
  syntaxString: '字符串',
  syntaxComment: '注释',
}
function systemMode(): ThemeMode {
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}
function readAppearance(): Appearance {
  try {
    const value = JSON.parse(localStorage.getItem('aw-appearance') ?? 'null')
    if (
      value &&
      typeof value.style === 'string' &&
      ['system', 'light', 'dark'].includes(value.mode)
    )
      return value
  } catch {
    /* 无效浏览器配置回到默认 */
  }
  return defaultAppearance
}
function readCustom(): Theme[] {
  try {
    const data: unknown = JSON.parse(localStorage.getItem('aw-custom-themes') ?? '[]')
    return Array.isArray(data)
      ? data
          .flatMap((value) => {
            try {
              return [parseCustomTheme(value)]
            } catch {
              return []
            }
          })
          .slice(0, 20)
      : []
  } catch {
    return []
  }
}

export function ThemeManager({ extensionThemes = [] }: { extensionThemes?: Theme[] }) {
  const [appearance, setAppearance] = useState(readAppearance)
  const [system, setSystem] = useState(systemMode)
  const [custom, setCustom] = useState(readCustom)
  const [open, setOpen] = useState(false)
  const [preview, setPreview] = useState<Appearance | null>(null)
  const [draft, setDraft] = useState<Theme | null>(null)
  const [error, setError] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const extras = useMemo(
    () =>
      [...extensionThemes, ...custom].filter(
        (theme, index, all) =>
          !builtInThemes.some((t) => t.id === theme.id) &&
          all.findIndex((t) => t.id === theme.id) === index
      ),
    [extensionThemes, custom]
  )
  const selected = preview ?? appearance
  const mode = selected.mode === 'system' ? system : selected.mode
  const active = draft ?? resolveTheme(selected.style, mode, extras)

  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)')
    const listener = () => setSystem(systemMode())
    media.addEventListener('change', listener)
    return () => media.removeEventListener('change', listener)
  }, [])
  useEffect(() => {
    const root = document.documentElement
    for (const [name, value] of Object.entries(cssVariables(active)))
      root.style.setProperty(name, value)
    root.dataset.theme = active.id
    root.dataset.themeMode = active.mode
    root.classList.toggle('dark', active.mode === 'dark')
    root.style.colorScheme = active.mode
  }, [active])
  useEffect(() => {
    localStorage.setItem('aw-appearance', JSON.stringify(appearance))
    localStorage.setItem('aw-custom-themes', JSON.stringify(custom))
  }, [appearance, custom])

  function close(next: boolean) {
    setOpen(next)
    if (!next) {
      setPreview(null)
      setDraft(null)
      setError('')
    }
  }
  function selectStyle(style: string) {
    setDraft(null)
    setPreview({ ...selected, style })
  }
  function save(theme: Theme) {
    try {
      const valid = parseCustomTheme(theme)
      if (extensionThemes.some((t) => t.id === valid.id)) throw Error('主题与扩展主题 ID 冲突')
      setCustom((old) => [...old.filter((t) => t.id !== valid.id), valid].slice(-20))
      setAppearance({ style: valid.id, mode: valid.mode })
      setDraft(null)
      setPreview(null)
      setError('')
    } catch (e) {
      setError(e instanceof Error ? e.message : '主题无效')
    }
  }
  function exportTheme() {
    const exportable =
      builtInThemes.some((t) => t.id === active.id) ||
      extensionThemes.some((t) => t.id === active.id)
        ? { ...active, id: 'custom-' + active.id, name: active.name + ' 副本' }
        : active
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(exportable, null, 2)], { type: 'application/json' })
    )
    const a = document.createElement('a')
    a.download = exportable.id + '.json'
    a.href = url
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  const card = (id: string, theme: Theme) => (
    <button
      key={id}
      type="button"
      aria-pressed={!draft && selected.style === id}
      className="rounded-xl border p-3 text-left text-sm aria-pressed:border-primary aria-pressed:bg-accent"
      onClick={() => selectStyle(id)}
    >
      <div className="mb-2 flex gap-1.5" aria-hidden="true">
        {(['background', 'sidebar', 'primary', 'accent', 'success'] as const).map((token) => (
          <span
            key={token}
            className="size-5 rounded-md border"
            style={{ backgroundColor: theme.tokens[token] }}
          />
        ))}
      </div>
      <span className="font-medium">{theme.name}</span>
      {selected.style === id && !draft && <Check className="ml-1 inline size-3 text-primary" />}
    </button>
  )
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        title="主题设置"
        aria-label="主题设置"
        onClick={() => setOpen(true)}
      >
        <Palette className="size-4" />
        <span className="hidden sm:inline">主题</span>
      </Button>
      <Dialog open={open} onOpenChange={close}>
        <DialogContent className="max-h-[85dvh] overflow-auto sm:max-w-2xl">
          <DialogTitle>外观设置</DialogTitle>
          <DialogDescription>风格与显示模式独立选择，不影响模型或会话。</DialogDescription>
          {error && (
            <p role="alert" className="rounded-lg bg-muted p-2 text-sm text-error">
              {error}
            </p>
          )}
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-medium">显示模式</h3>
            <div className="flex rounded-lg border p-1" aria-label="显示模式">
              {(
                [
                  { id: 'system', name: '系统', Icon: Monitor },
                  { id: 'light', name: '浅色', Icon: Sun },
                  { id: 'dark', name: '深色', Icon: Moon },
                ] as const
              ).map(({ id, name, Icon }) => (
                <Button
                  key={id}
                  variant={selected.mode === id ? 'secondary' : 'ghost'}
                  size="sm"
                  aria-pressed={selected.mode === id}
                  disabled={!themeFamilies.some((f) => f.id === selected.style)}
                  onClick={() => {
                    setDraft(null)
                    setPreview({ ...selected, mode: id })
                  }}
                >
                  <Icon size={14} />
                  {name}
                </Button>
              ))}
            </div>
          </div>
          <h3 className="text-sm font-medium">内置风格</h3>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {themeFamilies.map((family) => card(family.id, family[mode]))}
          </div>
          <h3 className="text-sm font-medium">经典与自定义主题</h3>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {[...classicThemes, ...extras].map((theme) => card(theme.id, theme))}
          </div>
          <div className="flex flex-wrap gap-2">
            <input
              type="file"
              accept=".json,application/json"
              aria-label="导入主题文件"
              ref={input}
              className="hidden"
              onChange={async (event) => {
                const file = event.target.files?.[0]
                if (file)
                  try {
                    if (file.size > 64_000) throw Error('主题文件过大')
                    setDraft(parseCustomTheme(JSON.parse(await file.text())))
                    setError('')
                  } catch (e) {
                    setError(e instanceof Error ? e.message : '主题文件无效')
                  }
                event.target.value = ''
              }}
            />
            <Button variant="outline" size="sm" onClick={() => input.current?.click()}>
              <Upload size={16} />
              导入 JSON
            </Button>
            <Button variant="outline" size="sm" onClick={exportTheme}>
              <Download size={16} />
              导出当前
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                setDraft({
                  ...structuredClone(active),
                  id: 'custom-' + crypto.randomUUID().slice(0, 8),
                  name: '我的主题',
                })
              }
            >
              创建自定义主题
            </Button>
          </div>
          {draft && (
            <section className="rounded-xl border p-3">
              <label className="block text-sm">
                主题名称
                <input
                  aria-label="自定义主题名称"
                  className="ml-2 rounded-md border bg-card px-2 py-1"
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                />
              </label>
              <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
                {tokenNames.map((name) => (
                  <label className="flex items-center justify-between gap-2 text-xs" key={name}>
                    {labels[name]}
                    <input
                      aria-label={labels[name]}
                      type="color"
                      className="h-7 w-10"
                      value={draft.tokens[name]}
                      onChange={(e) =>
                        setDraft({ ...draft, tokens: { ...draft.tokens, [name]: e.target.value } })
                      }
                    />
                  </label>
                ))}
              </div>
            </section>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => close(false)}>
              取消预览
            </Button>
            <Button
              onClick={() => {
                if (draft) save(draft)
                else {
                  setAppearance(selected)
                  close(false)
                }
              }}
            >
              {draft ? '保存自定义主题' : '应用主题'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
