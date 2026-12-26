import { Worker } from 'node:worker_threads'
import { artifactMaxBinaryBytes, generateDocumentSchema } from '@agent-workbench/protocol/artifacts'
import { documentMediaTypes, type DocumentMediaType } from '@agent-workbench/protocol/attachments'
import { readDocument } from '../agent/document-reader.ts'

export class DocumentGenerationError extends Error {}

/** 独立受限 Worker 执行固定格式适配器，不运行模型代码，不传递模型密钥或工作区。 */
export async function generateDocument(
  value: unknown,
  env: NodeJS.ProcessEnv = process.env,
  signal?: AbortSignal
) {
  const input = generateDocumentSchema.parse(value)
  signal?.throwIfAborted()
  const bytes = await new Promise<Buffer>((resolve, reject) => {
    const worker = new Worker(
      new URL(import.meta.url.endsWith('.ts') ? './worker.ts' : './worker.js', import.meta.url),
      {
        workerData: {
          input,
          pdfFont: env.AGENT_DOCUMENT_PDF_FONT,
          pdfFace: env.AGENT_DOCUMENT_PDF_FACE,
        },
        env: {},
        execArgv: [],
        resourceLimits: { maxOldGenerationSizeMb: 192, maxYoungGenerationSizeMb: 32 },
      }
    )
    let settled = false
    const finish = (error?: Error, result?: Buffer) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
      void worker.terminate()
      if (error) reject(error)
      else resolve(result!)
    }
    const cancel = () => finish(new DocumentGenerationError('文档生成已取消'))
    const timer = setTimeout(() => finish(new DocumentGenerationError('文档生成超时')), 20000)
    signal?.addEventListener('abort', cancel, { once: true })
    if (signal?.aborted) cancel()
    worker.once('message', (value: unknown) => {
      if (
        value instanceof Uint8Array &&
        value.byteLength > 0 &&
        value.byteLength <= artifactMaxBinaryBytes
      )
        finish(undefined, Buffer.from(value))
      else if (
        value &&
        typeof value === 'object' &&
        'error' in value &&
        typeof value.error === 'string'
      )
        finish(new DocumentGenerationError(value.error))
      else finish(new DocumentGenerationError('文档生成未返回有效文件'))
    })
    worker.once('error', () => finish(new DocumentGenerationError('文档生成失败')))
    worker.once('exit', () => finish(new DocumentGenerationError('文档生成提前退出')))
  })
  const mediaType: DocumentMediaType = documentMediaTypes[input.format]
  // 使用独立已有解析器验证真实格式及可提取正文；不信任扩展名或生成器自述。
  try {
    const extracted = await readDocument(bytes, mediaType)
    const normalized = (text: string) => text.replace(/\s+/gu, '')
    const actual = normalized(extracted)
    const expected =
      input.format === 'xlsx'
        ? [
            input.sheet,
            ...input.rows
              .flat()
              .filter((value) => value !== null)
              .map((value) =>
                typeof value === 'boolean' ? (value ? 'TRUE' : 'FALSE') : String(value)
              ),
          ]
        : [input.title, ...input.paragraphs]
    if (expected.some((part) => normalized(part) && !actual.includes(normalized(part))))
      throw Error('内容不匹配')
  } catch {
    throw new DocumentGenerationError('生成文件未通过独立格式及内容校验，未保存')
  }
  signal?.throwIfAborted()
  return { name: input.name, mediaType, bytes }
}
