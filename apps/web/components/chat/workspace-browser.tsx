import { useEffect, useState } from 'react'
import { ChevronLeft, FileText, Folder, Plus, RefreshCw } from 'lucide-react'
import {
  maxTextAttachmentBytes,
  type WorkspaceDirectory,
  type WorkspaceFilePreview,
} from '@agent-workbench/protocol/attachments'
import { api, path } from '../../lib/api.ts'
import { Button } from '../ui/button.tsx'

/** 按需浏览当前会话工作区；读取不会调用模型，不提供写入或完整文件树缓存。 */
export function WorkspaceBrowser({
  session,
  label,
  canReference,
  onReference,
}: {
  session: string
  label: string
  canReference: boolean
  onReference: (file: WorkspaceFilePreview) => void
}) {
  const [directory, setDirectory] = useState('')
  const [revision, setRevision] = useState(0)
  const [fileRevision, setFileRevision] = useState(0)
  const [listing, setListing] = useState<WorkspaceDirectory>()
  const [selected, setSelected] = useState<string>()
  const [file, setFile] = useState<WorkspaceFilePreview>()
  const [listError, setListError] = useState('')
  const [fileError, setFileError] = useState('')
  const root = path(session) + '/workspace'
  useEffect(() => {
    const abort = new AbortController()
    setListing(undefined)
    setListError('')
    setSelected(undefined)
    setFile(undefined)
    setFileError('')
    void api<WorkspaceDirectory>(
      root + '/files' + (directory ? '?directory=' + encodeURIComponent(directory) : ''),
      undefined,
      abort.signal
    )
      .then((value) => {
        if (!abort.signal.aborted) setListing(value)
      })
      .catch((error) => {
        if (!abort.signal.aborted)
          setListError(error instanceof Error ? error.message : '无法读取目录')
      })
    return () => abort.abort()
  }, [root, directory, revision])
  useEffect(() => {
    const abort = new AbortController()
    setFile(undefined)
    setFileError('')
    if (selected)
      void api<WorkspaceFilePreview>(
        root + '/file?path=' + encodeURIComponent(selected),
        undefined,
        abort.signal
      )
        .then((value) => {
          if (!abort.signal.aborted) setFile(value)
        })
        .catch((error) => {
          if (!abort.signal.aborted)
            setFileError(error instanceof Error ? error.message : '无法预览文件')
        })
    return () => abort.abort()
  }, [root, selected, revision, fileRevision])
  function navigate(next: string) {
    if (next === directory) return
    setListing(undefined)
    setSelected(undefined)
    setFile(undefined)
    setListError('')
    setFileError('')
    setDirectory(next)
  }
  function selectFile(next: string) {
    if (next === selected) {
      setFile(undefined)
      setFileError('')
      setFileRevision((v) => v + 1)
      return
    }
    setFile(undefined)
    setFileError('')
    setSelected(next)
  }
  const parent = directory.split('/').slice(0, -1).join('/')
  return (
    <section aria-label="工作区文件浏览" className="min-w-0 space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-medium truncate">{label}</p>
          <p className="text-xs text-muted-foreground">只读浏览 · 不调用模型，不改变权限</p>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="刷新工作区"
          onClick={() => {
            setListing(undefined)
            setFile(undefined)
            setSelected(undefined)
            setRevision((v) => v + 1)
          }}
        >
          <RefreshCw size={14} />
        </Button>
      </div>
      <nav
        aria-label="工作区目录"
        className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground"
      >
        <button
          type="button"
          className="rounded px-1.5 py-1 hover:bg-muted"
          onClick={() => navigate('')}
        >
          项目
        </button>
        {directory
          .split('/')
          .filter(Boolean)
          .map((name, index, parts) => (
            <span key={index} className="flex gap-1 items-center min-w-0">
              /
              <button
                type="button"
                className="rounded px-1.5 py-1 hover:bg-muted break-all"
                onClick={() => navigate(parts.slice(0, index + 1).join('/'))}
              >
                {name}
              </button>
            </span>
          ))}
      </nav>
      {listError ? (
        <p role="alert" className="text-sm text-muted-foreground">
          {listError}
        </p>
      ) : !listing ? (
        <p role="status" className="text-xs text-muted-foreground">
          正在读取目录…
        </p>
      ) : (
        <div className="max-h-64 overflow-y-auto space-y-0.5">
          {directory && (
            <Button
              variant="ghost"
              size="sm"
              className="w-full justify-start"
              onClick={() => navigate(parent)}
            >
              <ChevronLeft size={14} /> 返回上级
            </Button>
          )}
          {!listing.entries.length && (
            <p className="p-2 text-xs text-muted-foreground">暂无可访问的文件。</p>
          )}
          {listing.entries.map((entry) => (
            <Button
              key={entry.path}
              size="sm"
              variant={selected === entry.path ? 'secondary' : 'ghost'}
              className="w-full justify-start"
              title={entry.path}
              onClick={() =>
                entry.type === 'directory' ? navigate(entry.path) : selectFile(entry.path)
              }
            >
              {entry.type === 'directory' ? <Folder size={14} /> : <FileText size={14} />}
              <span className="truncate">{entry.path.split('/').at(-1)}</span>
            </Button>
          ))}
          {listing.truncated && (
            <p className="p-2 text-xs text-muted-foreground">
              仅显示前 200 项；目录其余项目未读取。
            </p>
          )}
        </div>
      )}
      {selected && (
        <div className="rounded-lg border p-3 space-y-2 min-w-0">
          <p className="break-all text-sm font-medium">{selected}</p>
          {fileError ? (
            <p role="alert" className="text-xs text-muted-foreground">
              {fileError}
            </p>
          ) : !file || file.path !== selected ? (
            <p role="status" className="text-xs text-muted-foreground">
              正在预览…
            </p>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-muted-foreground" title={file.sha256}>
                  UTF-8 · {file.size} B<br />
                  版本 {file.sha256.slice(0, 12)}
                </span>
                <Button
                  size="sm"
                  disabled={!canReference || !file.size || file.size > maxTextAttachmentBytes}
                  onClick={() => onReference(file)}
                >
                  <Plus size={14} /> 引用到消息
                </Button>
              </div>
              <pre
                aria-label="工作区文件内容"
                className="max-h-[40dvh] rounded-md bg-muted overflow-auto p-3 text-xs whitespace-pre-wrap break-words"
              >
                {file.text || '（空文件）'}
              </pre>
              <p className="text-xs text-muted-foreground">
                {file.size > maxTextAttachmentBytes
                  ? '文件超过 32 KiB 引用限制，仅可浏览。'
                  : '仅将明确引用的文件正文发送给模型；发送时重新核对版本。'}
              </p>
            </>
          )}
        </div>
      )}
    </section>
  )
}
