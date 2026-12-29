import { SelectField, SelectOption } from '../ui/select-field.tsx'
import { Textarea } from '../ui/textarea.tsx'
import { useState, useEffect } from 'react'
import { Download, Files, FileText, Pencil, RefreshCw, Maximize2 } from 'lucide-react'
import type {
  Artifact,
  ArtifactMeta,
  ArtifactVersionList,
} from '@agent-workbench/protocol/artifacts'
import { artifactMaxBytes, artifactContentSchema } from '@agent-workbench/protocol/artifacts'
import { api, path } from '../../lib/api.ts'
import { ArtifactPreview, ArtifactSource } from './artifact-preview.tsx'
import { artifactFormat } from '../../lib/artifact-preview.ts'
import { Button } from '../ui/button.tsx'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../ui/dialog.tsx'

/** 受信任的会话文件面板；模型生成的内容仅作安全文本预览。 */
export function ArtifactDialog({
  session,
  editable,
  inline = false,
  onDirtyChange,
  canReference = false,
  onReference,
}: {
  session: string
  editable: boolean
  inline?: boolean
  onDirtyChange?: (dirty: boolean) => void
  canReference?: boolean
  onReference?: (file: Artifact) => boolean
}) {
  const root = path(session) + '/artifacts'
  const [open, setOpen] = useState(false)
  const [items, setItems] = useState<ArtifactMeta[]>([])
  const [selected, setSelected] = useState<Artifact>()
  const [versions, setVersions] = useState<ArtifactVersionList>()
  const [view, setView] = useState<'preview' | 'source'>('preview')
  const [fullscreen, setFullscreen] = useState(false)
  const [draft, setDraft] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const dirty = draft !== undefined && draft !== selected?.content
  useEffect(() => {
    onDirtyChange?.(dirty)
  }, [dirty, onDirtyChange])
  const mayDiscard = () => !dirty || window.confirm('放弃未保存的产物修改？')

  function report(e: unknown) {
    setError(e instanceof Error ? e.message : '无法读取或保存产物')
  }
  async function load(id?: string) {
    setError('')
    setBusy(true)
    setDraft(undefined)
    setSelected(undefined)
    setVersions(undefined)
    try {
      const files = await api<ArtifactMeta[]>(root)
      setItems(files)
      const match = files.find((file) => file.id === id)
      if (match) await readFile(match)
    } catch (e) {
      report(e)
    } finally {
      setBusy(false)
    }
  }
  async function readFile(item: ArtifactMeta, version?: number) {
    const endpoint = root + '/' + item.id
    if (item.mediaType) {
      setVersions(undefined)
      setSelected(await api<Artifact>(endpoint))
      return
    }
    const revision = await api<ArtifactVersionList>(endpoint + '/versions')
    const exact = version ?? revision.currentVersion
    const file = await api<Artifact>(endpoint + '/versions/' + exact)
    setVersions(revision)
    setSelected(file)
  }
  async function select(item: ArtifactMeta, version?: number) {
    if (busy || !mayDiscard()) return
    setError('')
    setView('preview')
    setBusy(true)
    setSelected(undefined)
    setVersions(undefined)
    setDraft(undefined)
    try {
      await readFile(item, version)
    } catch (e) {
      report(e)
    } finally {
      setBusy(false)
    }
  }
  async function save() {
    if (
      !selected ||
      draft === undefined ||
      !editable ||
      busy ||
      selected.version !== versions?.currentVersion
    )
      return
    if (!artifactContentSchema.safeParse(draft).success) {
      setError('产物限 32 KiB UTF-8 文本，禁止控制字符')
      return
    }
    setBusy(true)
    setError('')
    try {
      const file = await api<Artifact>(root + '/' + selected.id, {
        expectedVersion: selected.version,
        content: draft,
      })
      setSelected(file)
      setItems((old) => old.map((item) => (item.id === file.id ? file : item)))
      setDraft(undefined)
      // 保存 CAS 成功后以响应版本更新列表，不把后续读取失败误报成保存失败。
      setVersions((old) => ({
        currentVersion: file.version,
        versions: [
          { version: file.version, size: file.size, updated: file.updated, current: true },
          ...(old?.versions ?? [])
            .filter((item) => item.version !== file.version)
            .map((item) => ({ ...item, current: false })),
        ],
      }))
    } catch (e) {
      report(e)
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    if (inline) void load()
  }, [inline, session])
  const format = selected ? artifactFormat(selected.name) : 'text'
  const binary = !!selected?.mediaType
  const historical = !!selected && !binary && selected.version !== versions?.currentVersion
  const downloadHref = selected
    ? root +
      '/' +
      selected.id +
      (binary ? '/download' : '/versions/' + selected.version + '/download')
    : ''
  const sourceOnly = format === 'javascript' || format === 'css'
  const displayControls = selected && !binary && (
    <div aria-label="产物显示方式" className="flex flex-wrap items-center gap-1">
      {format !== 'text' && (
        <>
          <Button
            size="sm"
            variant={view === 'preview' && !sourceOnly ? 'secondary' : 'ghost'}
            aria-pressed={view === 'preview' && !sourceOnly}
            disabled={sourceOnly}
            onClick={() => setView('preview')}
          >
            预览
          </Button>
          <Button
            size="sm"
            variant={view === 'source' || sourceOnly ? 'secondary' : 'ghost'}
            aria-pressed={view === 'source' || sourceOnly}
            onClick={() => setView('source')}
          >
            源码
          </Button>
        </>
      )}
      {!fullscreen && (
        <Button size="sm" variant="outline" className="ml-auto" onClick={() => setFullscreen(true)}>
          <Maximize2 size={14} /> 全屏
        </Button>
      )}
    </div>
  )
  function displayFile(full = false) {
    if (!selected) return null
    if (selected.mediaType)
      return (
        <div aria-label="二进制文档" className="space-y-2 rounded-md border bg-muted/40 p-3">
          <div className="flex gap-2 items-center">
            <span className="rounded-md bg-muted px-3 py-2 text-xs font-semibold">
              {selected.name.split('.').at(-1)?.toUpperCase()}
            </span>
            <div>
              <p className="text-sm font-medium">可下载文档</p>
              <p className="text-xs text-muted-foreground">格式与内容已校验</p>
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            真实二进制文件，支持下载；不提供文本编辑或执行预览。
          </p>
        </div>
      )
    return (
      <>
        {sourceOnly && (
          <p className="rounded-md border p-2 text-xs text-muted-foreground">
            {format === 'javascript'
              ? 'JavaScript 执行无法确保阻断网络和导航，因此只提供源码及下载。'
              : '独立 CSS 文件没有隔离 HTML 目标，仅提供源码及下载；HTML 内嵌受控样式可静态预览。'}
          </p>
        )}
        {sourceOnly || view === 'source' || format === 'text' ? (
          <ArtifactSource content={selected.content} fullscreen={full} />
        ) : (
          <ArtifactPreview name={selected.name} content={selected.content} fullscreen={full} />
        )}
      </>
    )
  }
  const content = (
    <>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div
        className={
          inline
            ? 'grid min-w-0 gap-3'
            : 'grid min-w-0 gap-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]'
        }
      >
        <div className="min-w-0 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs text-muted-foreground">文件 · {items.length}</span>
            <Button
              size="icon-sm"
              variant="ghost"
              title="刷新产物"
              aria-label="刷新产物"
              disabled={busy}
              onClick={() => {
                if (mayDiscard()) void load(selected?.id)
              }}
            >
              <RefreshCw size={14} />
            </Button>
          </div>
          {!items.length && (
            <p className="rounded-lg border p-3 text-sm text-muted-foreground">
              暂无产物。可以请 Agent 生成报告或代码文件。
            </p>
          )}
          <div className="max-h-64 space-y-1 overflow-y-auto">
            {items.map((item) => (
              <Button
                key={item.id}
                size="sm"
                variant={selected?.id === item.id ? 'secondary' : 'ghost'}
                className="w-full justify-start"
                title={item.name}
                disabled={busy}
                onClick={() => void select(item)}
              >
                <FileText size={14} />
                <span className="min-w-0 truncate">{item.name}</span>
              </Button>
            ))}
          </div>
        </div>
        <div className="min-w-0 space-y-3 rounded-lg border p-3">
          {selected ? (
            <>
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="break-all text-sm font-medium">{selected.name}</p>
                  <p className="text-xs text-muted-foreground">
                    版本 {selected.version} · {selected.size} B
                    {historical ? ' · 历史只读' : binary ? '' : ' · 当前版本'}
                  </p>
                </div>
                <div className="flex gap-1">
                  {draft === undefined && !binary && (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={!editable || busy || historical}
                      onClick={() => setDraft(selected.content)}
                    >
                      <Pencil size={14} /> 编辑
                    </Button>
                  )}
                  <Button asChild variant="outline" size="sm">
                    <a href={downloadHref} download={selected.name}>
                      <Download size={14} /> 下载
                    </a>
                  </Button>
                </div>
              </div>
              {!binary && versions && (
                <div className="space-y-2 rounded-md border p-2">
                  <label className="block text-xs font-medium">
                    版本历史 · {versions.versions.length} 项 · 当前 v{versions.currentVersion}
                    <SelectField
                      className="mt-1 w-full text-xs"
                      aria-label="产物版本历史"
                      value={selected.version}
                      disabled={busy}
                      onValueChange={(nextValue) => void select(selected, Number(nextValue))}
                    >
                      {versions.versions.map((revision) => (
                        <SelectOption key={revision.version} value={revision.version}>
                          v{revision.version}
                          {revision.current ? ' · 当前' : ' · 历史'} · {revision.size} B
                        </SelectOption>
                      ))}
                    </SelectField>
                  </label>
                  <p className="text-xs text-muted-foreground">
                    所选 v{selected.version} · {new Date(selected.updated).toLocaleString('zh-CN')}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {historical
                      ? '历史版本不可编辑；下载和引用始终使用此版本。'
                      : '仅当前版本可编辑，保存产生新版本。'}
                  </p>
                  {!selected.size && (
                    <p className="text-xs text-muted-foreground">空文本版本不可引用。</p>
                  )}
                  {onReference && (
                    <>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={!canReference || busy || draft !== undefined || !selected.size}
                        aria-label={'引用 v' + selected.version + ' 到输入框'}
                        onClick={() => onReference(selected)}
                      >
                        基于此版本继续修改
                      </Button>
                      <p className="text-xs text-muted-foreground">
                        仅引用到输入框，不自动发送；旧版本不会被覆盖，Agent 更新仍需审批。
                      </p>
                    </>
                  )}
                </div>
              )}
              {draft === undefined ? (
                <>
                  {!fullscreen && displayControls}
                  {!fullscreen && displayFile()}
                </>
              ) : (
                <>
                  <Textarea
                    aria-label="编辑产物正文"
                    className="min-h-48 w-full resize-y font-mono text-xs"
                    value={draft}
                    disabled={!editable || busy}
                    onChange={(event) => setDraft(event.target.value)}
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs text-muted-foreground">
                      {new TextEncoder().encode(draft).byteLength}/{artifactMaxBytes} B
                    </span>
                    <div className="flex gap-2">
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        onClick={() => setDraft(undefined)}
                      >
                        取消
                      </Button>
                      <Button
                        size="sm"
                        disabled={!editable || busy || !dirty}
                        onClick={() => void save()}
                      >
                        保存产物
                      </Button>
                    </div>
                  </div>
                </>
              )}
            </>
          ) : (
            <p className="text-sm text-muted-foreground">
              {busy ? '加载中…' : '选择文件以查看内容'}
            </p>
          )}
        </div>
      </div>
      {selected && (
        <Dialog open={fullscreen} onOpenChange={setFullscreen}>
          <DialogContent className="max-h-[94dvh] overflow-y-auto sm:max-w-5xl">
            <DialogTitle>{selected.name} · 全屏产物</DialogTitle>
            <DialogDescription>版本 {selected.version} · 安全显示，不执行代码。</DialogDescription>
            <div className="flex items-center justify-between gap-2">
              {displayControls}
              <Button asChild variant="outline" size="sm">
                <a href={downloadHref} download={selected.name}>
                  <Download size={14} /> 下载
                </a>
              </Button>
            </div>
            {displayFile(true)}
          </DialogContent>
        </Dialog>
      )}
    </>
  )
  return inline ? (
    content
  ) : (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (busy || (!value && !mayDiscard())) return
        setOpen(value)
        if (value) void load()
      }}
    >
      <Button
        aria-label="会话产物"
        title="会话产物"
        size="icon-sm"
        className="aw-action"
        variant="ghost"
        onClick={() => {
          setOpen(true)
          void load()
        }}
      >
        <Files size={16} />
      </Button>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl">
        <DialogTitle>会话产物</DialogTitle>
        <DialogDescription>
          由 Agent 创建的文本文件。仅预览内容，不执行代码；文件更新需要保存。
        </DialogDescription>
        {content}
      </DialogContent>
    </Dialog>
  )
}
