import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { ManagementInfo, SkillInfo } from '@agent-workbench/protocol/search'
import { FileText, LoaderCircle, Package, Blocks, Terminal } from 'lucide-react'
import type {
  WorkspaceFilePreview,
  WorkspaceFileSuggestions,
} from '@agent-workbench/protocol/attachments'
import { api, path } from '../../lib/api.ts'
import {
  composerToken,
  removeComposerToken,
  shortcutCommands,
  type ShortcutCommand,
} from '../../lib/composer-shortcuts.ts'

export function useComposerShortcuts({
  session,
  text,
  caret,
  composing,
  hasSelection,
  isCurrent,
  disabled,
  workspaceAvailable,
  enabledCommand,
  onReference,
  onCommand,
  onSkill,
  onText,
}: {
  session?: string
  text: string
  caret: number
  composing: boolean
  hasSelection: boolean
  isCurrent: () => boolean
  disabled: boolean
  workspaceAvailable: boolean
  enabledCommand: (id: ShortcutCommand) => boolean
  onReference: (file: WorkspaceFilePreview) => boolean
  onCommand: (id: ShortcutCommand) => void
  onSkill: (skill: SkillInfo) => boolean
  onText: (text: string, caret: number) => void
}) {
  const token = composerToken(text, caret)
  const key = JSON.stringify([session, text, caret])
  const [dismissed, setDismissed] = useState('')
  const [search, setSearch] = useState<{
    key: string
    result?: WorkspaceFileSuggestions
    error?: string
  }>()
  const [active, setActive] = useState(0)
  const [selecting, setSelecting] = useState(false)
  const [selectError, setSelectError] = useState('')
  const selection = useRef<AbortController | undefined>(undefined)
  const latest = useRef({ key, session, disabled, composing, workspaceAvailable })
  latest.current = { key, session, disabled, composing, workspaceAvailable }
  const [commandsError, setCommandsError] = useState(false)
  const [extensionCommands, setExtensionCommands] = useState<{
    session?: string
    details: ManagementInfo
  }>()
  const commandOpen = token?.kind === 'command' && !disabled && !composing
  useEffect(() => {
    if (!commandOpen) return
    const abort = new AbortController()
    setExtensionCommands(undefined)
    setCommandsError(false)
    void api<ManagementInfo>(
      '/api/tools/management' + (session ? '?session=' + encodeURIComponent(session) : ''),
      undefined,
      abort.signal
    )
      .then((details) => {
        if (!abort.signal.aborted) setExtensionCommands({ session, details })
      })
      .catch(() => {
        if (!abort.signal.aborted) setCommandsError(true)
      })
    return () => abort.abort()
  }, [session, commandOpen])
  const extra =
    commandOpen && extensionCommands?.session === session ? extensionCommands?.details : undefined
  const builtins =
    token?.kind === 'command'
      ? shortcutCommands.filter(
          (command) => command.id.startsWith(token.query) && enabledCommand(command.id)
        )
      : []
  const commands = [
    ...builtins.map((command) => ({ ...command, builtin: command.id })),
    ...(token?.kind === 'command'
      ? (extra?.commands ?? [])
          .filter(
            (command) =>
              command.id.includes(token.query) ||
              command.description.toLowerCase().includes(token.query)
          )
          .map((command) => ({
            id: command.id,
            title: command.plugin ? '插件命令' : '技能命令',
            plugin: command.plugin,
            description: command.description + ' · 选中后填写任务',
            skill: extra?.skills.find(
              (s) =>
                s.name === command.skill.name &&
                s.digest === command.skill.digest &&
                s.manualAllowed
            ),
          }))
          .filter((command) => command.skill)
      : []),
  ]
  const visible =
    !!token &&
    !disabled &&
    !composing &&
    !hasSelection &&
    dismissed !== key &&
    (token.kind === 'mention' ? !!session && workspaceAvailable : commands.length > 0)
  const mention = visible && token?.kind === 'mention'
  const paths = mention && search?.key === key ? (search.result?.paths ?? []) : []
  const options = token?.kind === 'mention' ? paths : commands.map((command) => command.id)
  const index = Math.min(active, Math.max(0, options.length - 1))
  const loading = mention && search?.key !== key
  useEffect(() => {
    if (visible)
      document.getElementById('composer-shortcut-' + index)?.scrollIntoView({ block: 'nearest' })
  }, [visible, index])
  function cancelSelection() {
    selection.current?.abort()
    selection.current = undefined
    setSelecting(false)
  }
  useEffect(() => {
    cancelSelection()
    setActive(0)
    setSelectError('')
    // 失效的选择范围/令牌不保留旧结果，避免重新打开时选择过期项。
    setSearch(undefined)
    if (!mention || !session || !token) return
    const abort = new AbortController()
    const timer = setTimeout(() => {
      void api<WorkspaceFileSuggestions>(
        path(session) + '/workspace/suggest?q=' + encodeURIComponent(token.query),
        undefined,
        abort.signal
      )
        .then((result) => {
          if (!abort.signal.aborted && latest.current.key === key) setSearch({ key, result })
        })
        .catch((error) => {
          if (!abort.signal.aborted && latest.current.key === key)
            setSearch({ key, error: error instanceof Error ? error.message : '搜索失败' })
        })
    }, 140)
    return () => {
      clearTimeout(timer)
      abort.abort()
      selection.current?.abort()
    }
  }, [key, mention])
  useEffect(() => {
    if (disabled || composing) {
      cancelSelection()
    }
  }, [disabled, composing])
  function dismiss() {
    cancelSelection()
    setDismissed(key)
  }
  async function choose(option: number) {
    if (!visible || !token || selecting || !options[option] || !isCurrent()) return
    if (token.kind === 'command') {
      const command = commands[option]
      if (!command) return
      if ('builtin' in command) {
        if (!enabledCommand(command.builtin)) return
        onText('', 0)
        dismiss()
        onCommand(command.builtin)
      } else if (command.skill && onSkill(command.skill)) {
        onText('', 0)
        dismiss()
      }
      return
    }
    if (!session) return
    const filePath = paths[option]
    const abort = new AbortController()
    selection.current?.abort()
    selection.current = abort
    setSelecting(true)
    setSelectError('')
    try {
      const file = await api<WorkspaceFilePreview>(
        path(session) + '/workspace/file?path=' + encodeURIComponent(filePath),
        undefined,
        abort.signal
      )
      if (
        abort.signal.aborted ||
        latest.current.key !== key ||
        latest.current.session !== session ||
        latest.current.disabled ||
        latest.current.composing ||
        !latest.current.workspaceAvailable ||
        !isCurrent()
      )
        return
      if (file.path !== filePath || !onReference(file)) return
      const remaining = removeComposerToken(text, token)
      onText(remaining.text, remaining.caret)
      setDismissed(key)
    } catch (error) {
      if (!abort.signal.aborted && latest.current.key === key)
        setSelectError(error instanceof Error ? error.message : '文件不可引用')
    } finally {
      if (selection.current === abort) {
        selection.current = undefined
        setSelecting(false)
      }
    }
  }
  function handleKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (!visible || event.nativeEvent.isComposing || event.keyCode === 229 || composing)
      return false
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      dismiss()
      return true
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!options.length) return false
      event.preventDefault()
      setActive((index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length)
      return true
    }
    if (event.key === 'Enter' && !event.shiftKey && (options.length || mention)) {
      event.preventDefault()
      if (options.length) void choose(index)
      return true
    }
    return false
  }
  const popup =
    visible && token ? (
      <div
        className="absolute bottom-full left-2 right-2 z-30 mb-2 max-w-[460px] rounded-xl border bg-popover p-2 shadow-lg"
        aria-label={mention ? '引用工作区文件' : '快捷指令'}
      >
        <div className="flex items-center justify-between gap-2 px-2 py-1 text-xs text-muted-foreground">
          <span>{mention ? '引用工作区文件' : '快捷指令'}</span>
          <span>{mention ? '当前工作区' : '工作台 · 技能 · 插件'}</span>
        </div>
        <div
          id="composer-shortcut-options"
          role="listbox"
          aria-label={mention ? '文件建议' : '指令建议'}
          className="max-h-[min(40dvh,320px)] overflow-auto"
        >
          {options.map((option, i) => (
            <button
              key={option}
              id={'composer-shortcut-' + i}
              type="button"
              role="option"
              aria-selected={i === index}
              disabled={selecting}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setActive(i)}
              onClick={() => void choose(i)}
              className={
                'flex w-full items-center gap-2 text-left rounded-md px-2 py-2 text-sm max-sm:min-h-11 ' +
                (i === index ? 'bg-accent' : 'hover:bg-muted')
              }
            >
              {mention ? (
                <FileText size={15} className="shrink-0" />
              ) : 'builtin' in commands[i] ? (
                <Terminal size={15} className="shrink-0" />
              ) : commands[i].plugin ? (
                <Blocks size={15} className="shrink-0" />
              ) : (
                <Package size={15} className="shrink-0" />
              )}
              <span className="min-w-0 flex-1">
                <span className="block truncate">
                  {mention ? option.split('/').at(-1) : '/' + option + '　' + commands[i].title}
                </span>
                <span className="block truncate text-xs text-muted-foreground">
                  {mention ? option : commands[i].description}
                </span>
              </span>
              {i === index && (
                <kbd className="hidden sm:block rounded border px-1 text-[10px]">Enter</kbd>
              )}
            </button>
          ))}
        </div>
        {(loading || selecting) && (
          <p role="status" className="flex items-center gap-2 p-2 text-xs text-muted-foreground">
            <LoaderCircle size={14} className="animate-spin" />
            {selecting ? '核对可读取文件及版本…' : '正在搜索文件…'}
          </p>
        )}
        {!loading && !selecting && mention && !paths.length && (
          <p className="p-2 text-xs text-muted-foreground">{search?.error ?? '暂无可匹配文件'}</p>
        )}
        {!mention && commandsError && (
          <p role="status" className="p-2 text-xs text-muted-foreground">
            无法读取扩展命令。内置指令仍可用。
          </p>
        )}
        {selectError && (
          <p role="alert" className="p-2 text-xs text-destructive">
            {selectError}
          </p>
        )}
        {mention && search?.result?.truncated && (
          <p className="p-2 text-xs text-muted-foreground">
            有限目录搜索，未扫描整个工作区；请缩小路径或使用文件面板。
          </p>
        )}
        <div className="border-t p-2 pb-0 text-[11px] text-muted-foreground">
          ↑ ↓ 选择 · Enter {mention ? '引用' : '打开'} · Esc 关闭
          {mention ? ' · 发送时核对版本' : ' · 不执行 Shell'}
        </div>
      </div>
    ) : null
  return {
    popup,
    visible,
    activeId: visible && options.length ? 'composer-shortcut-' + index : undefined,
    handleKey,
    cancelSelection,
  }
}
