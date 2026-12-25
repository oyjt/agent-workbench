import { useRef, useState } from 'react'
import { FileText, Paperclip, X } from 'lucide-react'
import {
  maxAttachments,
  maxAttachmentBytes,
  maxTotalAttachmentBytes,
  type AttachmentPayload,
  type AttachmentView,
} from '@agent-workbench/protocol/attachments'
import { Button } from '../ui/button.tsx'

export type DraftAttachment = { payload: AttachmentPayload; preview: AttachmentView }
async function readFile(file: File): Promise<DraftAttachment> {
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(Error('读取附件失败'))
    reader.readAsDataURL(file)
  })
  const image = ['image/png', 'image/jpeg', 'image/webp'].includes(file.type)
  return {
    payload: { name: file.name, data: url.slice(url.indexOf(',') + 1) },
    preview: {
      name: file.name,
      size: file.size,
      mediaType: file.type || 'text/plain',
      ...(image ? { image: url } : {}),
    },
  }
}
export function AttachmentPicker({
  files,
  disabled,
  supportsImages,
  onChange,
  onError,
}: {
  files: DraftAttachment[]
  disabled: boolean
  supportsImages: boolean
  onChange: (files: DraftAttachment[]) => void
  onError: (message: string) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const [loading, setLoading] = useState(false)
  async function add(selected: FileList | null) {
    if (!selected?.length) return
    setLoading(true)
    try {
      const list = [...selected]
      if (
        files.length + list.length > maxAttachments ||
        list.some((f) => !f.size || f.size > maxAttachmentBytes) ||
        files.reduce((sum, f) => sum + f.preview.size, 0) +
          list.reduce((sum, f) => sum + f.size, 0) >
          maxTotalAttachmentBytes
      )
        throw Error('最多 3 个附件，每个不超过 2 MiB，总大小不超过 3 MiB')
      if (
        !supportsImages &&
        list.some((f) => f.type.startsWith('image/') || /\.(png|jpe?g|webp)$/i.test(f.name))
      )
        throw Error('当前模型没有启用图片输入')
      onChange([...files, ...(await Promise.all(list.map(readFile)))])
    } catch (e) {
      onError(e instanceof Error ? e.message : '附件读取失败')
    } finally {
      setLoading(false)
    }
  }
  return (
    <>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        aria-label="选择附件"
        accept={
          '.txt,.md,.json,.csv,.ts,.tsx,.js,.jsx,.py,.go,.rs,.java,.css,.html,.xml,.yaml,.yml,.toml,.sql,.sh,.log' +
          (supportsImages ? ',image/png,image/jpeg,image/webp' : '')
        }
        onChange={(e) => {
          void add(e.target.files)
          e.target.value = ''
        }}
      />
      <Button
        variant="ghost"
        type="button"
        size="icon-sm"
        aria-label="添加附件"
        title="添加附件"
        disabled={disabled || loading}
        onClick={() => input.current?.click()}
      >
        <Paperclip size={18} />
      </Button>
    </>
  )
}
export function DraftAttachments({
  files,
  onRemove,
}: {
  files: DraftAttachment[]
  onRemove: (index: number) => void
}) {
  return files.length > 0 ? (
    <div className="flex flex-wrap gap-2 px-1 pb-2">
      {files.map((f, i) => (
        <div
          key={f.payload.name + '-' + i}
          className="flex max-w-full items-center gap-2 rounded-lg border bg-muted px-2 py-1.5 text-xs"
        >
          {f.preview.image ? (
            <img src={f.preview.image} alt="附件缩略图" className="size-8 rounded object-cover" />
          ) : (
            <FileText size={16} />
          )}
          <span className="max-w-40 truncate" title={f.payload.name}>
            {f.payload.name}
          </span>
          <button
            type="button"
            aria-label={'移除附件 ' + f.payload.name}
            className="rounded p-1 hover:bg-accent"
            onClick={() => onRemove(i)}
          >
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  ) : null
}
