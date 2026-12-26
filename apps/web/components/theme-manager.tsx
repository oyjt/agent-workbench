import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Check, Download, Monitor, Moon, Sun, Upload } from 'lucide-react'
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
import { DropdownMenu } from 'radix-ui'
import { Button } from './ui/button.tsx'
import { DialogFooter } from './ui/dialog.tsx'

type DisplayMode = ThemeMode | 'system'
type Appearance = { style: string; mode: DisplayMode }
const defaultAppearance: Appearance = { style: 'neutral', mode: 'system' }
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

export function ThemeManager({
  extensionThemes = [],
  settings,
}: {
  extensionThemes?: Theme[]
  settings: (props: {
    appearance: ReactNode
    appearanceOpen: boolean
    onAppearanceClose: () => void
    onAppearanceStart: () => void
  }) => ReactNode
}) {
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
      <div
        aria-hidden="true"
        className="mb-2 flex h-20 overflow-hidden rounded-md border"
        style={{ backgroundColor: theme.tokens.background, borderColor: theme.tokens.border }}
      >
        <div className="w-1/3 space-y-1 p-2" style={{ backgroundColor: theme.tokens.sidebar }}>
          <div className="h-2 w-4 rounded" style={{ backgroundColor: theme.tokens.primary }} />
          {[0, 1].map((i) => (
            <div
              key={i}
              className="h-1 w-full rounded"
              style={{ backgroundColor: theme.tokens.border }}
            />
          ))}
        </div>
        <div className="flex flex-1 flex-col gap-2 p-2">
          <span
            className="ml-auto h-3 w-1/2 rounded"
            style={{ backgroundColor: theme.tokens.message }}
          />
          <span
            className="h-1 w-3/4 rounded"
            style={{ backgroundColor: theme.tokens.mutedForeground }}
          />
          <div
            className="mt-auto flex justify-end rounded border p-1"
            style={{ borderColor: theme.tokens.border }}
          >
            <span
              className="size-3 rounded-full"
              style={{ backgroundColor: theme.tokens.primary }}
            />
          </div>
        </div>
      </div>
      <span className="font-medium">{theme.name}</span>
      {selected.style === id && !draft && <Check className="ml-1 inline size-3 text-primary" />}
    </button>
  )
  const appearancePanel = (
    <>
      <h2 className="text-lg font-semibold">外观</h2>
      <p className="text-sm text-muted-foreground">
        主题配色与显示模式独立，应用前可实时预览。
      </p>{' '}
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
      <h3 className="text-sm font-medium">主题配色</h3>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {themeFamilies
          .filter((f) => ['neutral', 'zinc', 'blue', 'sage', 'rose', 'violet'].includes(f.id))
          .map((family) => card(family.id, family[mode]))}
      </div>
      <details>
        {' '}
        <summary className="cursor-pointer text-sm font-medium">经典与自定义主题</summary>
        <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
          {themeFamilies
            .filter((f) => !['neutral', 'zinc', 'blue', 'sage', 'rose', 'violet'].includes(f.id))
            .map((f) => card(f.id, f[mode]))}
          {[...classicThemes, ...extras].map((theme) => card(theme.id, theme))}
        </div>
      </details>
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
      <DialogFooter className="sticky bottom-0 z-10 border-t bg-card py-3">
        <Button variant="outline" onClick={() => close(false)}>
          取消预览
        </Button>
        <Button
          onClick={() => {
            if (draft) {
              save(draft)
            } else {
              setAppearance(selected)
              close(false)
            }
          }}
        >
          {draft ? '保存自定义主题' : '应用主题'}
        </Button>
      </DialogFooter>
    </>
  )
  return (
    <>
      {settings({
        appearance: appearancePanel,
        appearanceOpen: open,
        onAppearanceClose: () => close(false),
        onAppearanceStart: () => setOpen(true),
      })}
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            title="外观"
            aria-label="外观"
            className="aw-action"
          >
            {appearance.mode === 'system' ? (
              <Monitor size={17} />
            ) : appearance.mode === 'dark' ? (
              <Moon size={17} />
            ) : (
              <Sun size={17} />
            )}
          </Button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            sideOffset={6}
            className="z-50 min-w-40 rounded-lg border bg-popover p-1 shadow-lg"
          >
            <DropdownMenu.RadioGroup
              value={appearance.mode}
              onValueChange={(v) => {
                if (themeFamilies.some((f) => f.id === appearance.style))
                  setAppearance({ ...appearance, mode: v as DisplayMode })
              }}
            >
              {(
                [
                  ['light', '浅色'],
                  ['dark', '深色'],
                  ['system', '跟随系统'],
                ] as const
              ).map(([id, label]) => (
                <DropdownMenu.RadioItem
                  key={id}
                  value={id}
                  className="flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm data-[highlighted]:bg-accent"
                >
                  <DropdownMenu.ItemIndicator>
                    <Check size={14} />
                  </DropdownMenu.ItemIndicator>
                  {label}
                </DropdownMenu.RadioItem>
              ))}
            </DropdownMenu.RadioGroup>
            <DropdownMenu.Separator className="my-1 border-t" />
            <DropdownMenu.Item
              onSelect={() => setOpen(true)}
              className="cursor-pointer rounded-md px-3 py-2 text-sm data-[highlighted]:bg-accent"
            >
              主题设置
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </>
  )
}
