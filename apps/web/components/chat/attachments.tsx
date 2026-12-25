import { useRef } from 'react'
import { FileText, Paperclip, X } from 'lucide-react'
import {
  maxAttachments,
  maxAttachmentBytes,
  maxTotalAttachmentBytes,
  maxTextAttachmentBytes,
  maxTotalTextAttachmentBytes,
  textAttachmentExtensions,
  imageAttachmentExtensions,
  documentAttachmentExtensions,
  documentMediaTypeForName,
  imageAttachmentTypes,
  isTextAttachmentName,
  isSensitiveAttachmentName,
  attachmentPayloadSchema,
  type AttachmentPayload,
  type AttachmentView,
} from '@agent-workbench/protocol/attachments'
import { Button } from '../ui/button.tsx'

export type DraftAttachment = { payload: AttachmentPayload; preview: AttachmentView }
const payloadBytes = (file: DraftAttachment) =>
  Math.floor((file.payload.data.length * 3) / 4) -
  (file.payload.data.endsWith('==') ? 2 : file.payload.data.endsWith('=') ? 1 : 0)
async function readFile(file: File): Promise<DraftAttachment> {
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(Error('读取附件失败'))
    reader.readAsDataURL(file)
  })
  const image =
    !documentMediaTypeForName(file.name) && imageAttachmentTypes.some((type) => type === file.type)
  return {
    payload: attachmentPayloadSchema.parse({
      name: file.name,
      data: url.slice(url.indexOf(',') + 1),
    }),
    preview: {
      name: file.name,
      size: file.size,
      mediaType: documentMediaTypeForName(file.name) ?? (file.type || 'text/plain'),
      ...(image ? { image: url } : {}),
    },
  }
}
/** 选择、拖放与剪贴板统一使用相同的附件约束；服务端仍会重新校验。 */
export async function prepareAttachments(
  files: DraftAttachment[],
  list: File[],
  supportsImages: boolean
): Promise<DraftAttachment[]> {
  if (!list.length) return files
  if (
    files.length + list.length > maxAttachments ||
    list.some((f) => !f.size || f.size > maxAttachmentBytes) ||
    files.reduce((sum, f) => sum + payloadBytes(f), 0) + list.reduce((sum, f) => sum + f.size, 0) >
      maxTotalAttachmentBytes
  )
    throw Error('最多 3 个附件，每个不超过 2 MiB，总大小不超过 3 MiB')
  let textBytes = files
    .filter((file) => !file.preview.image && isTextAttachmentName(file.payload.name))
    .reduce((sum, file) => sum + payloadBytes(file), 0)
  for (const file of list) {
    if (isSensitiveAttachmentName(file.name)) throw Error('拒绝可能包含凭据的附件')
    const image =
      !documentMediaTypeForName(file.name) &&
      (imageAttachmentTypes.some((type) => type === file.type) ||
        imageAttachmentExtensions.some((ext) => file.name.toLowerCase().endsWith('.' + ext)))
    if (image && !supportsImages) throw Error('当前模型没有启用图片输入')
    if (!image && !documentMediaTypeForName(file.name)) {
      if (!isTextAttachmentName(file.name) || file.size > maxTextAttachmentBytes)
        throw Error('仅支持 UTF-8 文本（≤ 32 KiB）、PDF/DOCX/XLSX 文档及 PNG/JPEG/WebP 图片')
      textBytes += file.size
      if (textBytes > maxTotalTextAttachmentBytes) throw Error('文本附件总大小超过 40 KiB')
    }
  }
  return [...files, ...(await Promise.all(list.map(readFile)))]
}
export function AttachmentPicker({
  disabled,
  supportsImages,
  onFiles,
}: {
  disabled: boolean
  supportsImages: boolean
  onFiles: (files: File[]) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        aria-label="选择附件"
        accept={[
          ...textAttachmentExtensions.map((ext) => '.' + ext),
          ...documentAttachmentExtensions.map((ext) => '.' + ext),
          ...(supportsImages ? imageAttachmentTypes : []),
        ].join(',')}
        onChange={(e) => {
          onFiles(Array.from(e.target.files ?? []))
          e.target.value = ''
        }}
      />
      <Button
        variant="ghost"
        type="button"
        size="icon-sm"
        className="aw-action"
        aria-label="添加附件"
        title="添加附件"
        disabled={disabled}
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
