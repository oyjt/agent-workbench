import { useEffect, useRef, useState } from 'react'
import type {
  InstallationChange,
  InstallationEntry,
  InstallationState,
  SkillInstallPreview,
} from '@agent-workbench/protocol/search'
import { api } from '../lib/api.ts'
import { Button } from './ui/button.tsx'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './ui/dialog.tsx'

const endpoint = '/api/tools/installations'
type Confirmation = {
  entry: InstallationEntry
  action: 'install' | 'uninstall'
  revision: string
  content?: string
}

function status(entry: InstallationEntry) {
  if (entry.installed && entry.active) return '已纳入启动快照'
  if (entry.installed) return '已暂存 · 待重启'
  if (entry.active) return '已暂存卸载 · 当前快照仍保留'
  return '未安装'
}

function EntrySummary({ entry }: { entry: InstallationEntry }) {
  return (
    <div className="min-w-0 space-y-1">
      <strong className="break-all">{entry.name}</strong>
      {entry.description && <p className="break-words text-xs">{entry.description}</p>}
      <p className="break-all text-xs text-muted-foreground">
        来源：{entry.source}
        {entry.transport && ' · ' + entry.transport}
        {entry.endpoint && ' · ' + entry.endpoint}
      </p>
      <p className="break-all font-mono text-[11px] text-muted-foreground">
        SHA-256：{entry.digest}
      </p>
    </div>
  )
}

/** 受管安装与实际会话工具目录分开；所有变更均经明确确认和服务端版本核对。 */
export function ToolInstallations({ kind }: { kind: 'mcp' | 'skill' }) {
  const [state, setState] = useState<InstallationState>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [confirmation, setConfirmation] = useState<Confirmation>()
  const operation = useRef<AbortController>(undefined)
  const input = useRef<HTMLInputElement>(null)
  function begin() {
    if (operation.current) return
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
    void load()
    return () => {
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
  async function change() {
    if (!confirmation || !state || confirmation.revision !== state.revision) return
    const controller = begin()
    if (!controller) return
    const { entry, action, revision, content } = confirmation
    const base = { name: entry.name, digest: entry.digest, revision, confirmed: true as const }
    try {
      let request: InstallationChange
      if (entry.kind === 'mcp') request = { ...base, kind: 'mcp', action }
      else if (action === 'uninstall') request = { ...base, kind: 'skill', action }
      else if (content !== undefined) request = { ...base, kind: 'skill', action, content }
      else throw Error()
      const next = await api<InstallationState>(endpoint + '/change', request, controller.signal)
      if (!controller.signal.aborted) {
        setState(next)
        setConfirmation(undefined)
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
  const entries = kind === 'mcp' ? (state?.mcp ?? []) : (state?.skills ?? [])
  return (
    <section aria-label="受管安装" className="space-y-3 rounded-xl border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">受管{kind === 'mcp' ? ' MCP' : ' Skills'}</h3>
        <div className="flex flex-wrap items-center gap-1">
          <Button variant="ghost" size="sm" disabled={loading} onClick={() => void load()}>
            刷新受管清单
          </Button>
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
                导入 SKILL.md
              </Button>
            </>
          )}
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        仅管理显式受信任的本地来源，不下载、运行脚本或修改外部配置。安装/卸载只更新待重启清单；工具权限仍由原有策略决定。
      </p>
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
          {!entries.length && <p className="text-xs text-muted-foreground">当前没有受管安装。</p>}
          {entries.map((entry) => (
            <div key={entry.name + entry.digest} className="space-y-2 rounded-md border p-3">
              <EntrySummary entry={entry} />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-muted-foreground">{status(entry)}</span>
                {entry.installed && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={loading}
                    onClick={() => confirm(entry, 'uninstall')}
                  >
                    卸载 {entry.name}
                  </Button>
                )}
              </div>
            </div>
          ))}
          {kind === 'mcp' && (
            <div className="space-y-2 border-t pt-3">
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
            className="max-h-[82dvh] overflow-auto sm:max-w-lg"
            showCloseButton={!loading}
          >
            <DialogTitle>
              确认{confirmation.action === 'install' ? '安装' : '卸载'}受管工具
            </DialogTitle>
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
            {confirmation.content !== undefined && (
              <>
                <p className="text-sm font-medium">SKILL.md 原始文本（仅预览）</p>
                <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-md border p-2 text-xs">
                  {confirmation.content}
                </pre>
              </>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                variant="outline"
                disabled={loading}
                onClick={() => setConfirmation(undefined)}
              >
                取消
              </Button>
              <Button disabled={loading} onClick={() => void change()}>
                {loading
                  ? '正在保存…'
                  : confirmation.action === 'install'
                    ? '确认安装'
                    : '确认卸载'}
              </Button>
            </div>
          </DialogContent>
        )}
      </Dialog>
    </section>
  )
}
