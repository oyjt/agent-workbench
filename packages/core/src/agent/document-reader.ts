import { Worker } from 'node:worker_threads'
import {
  maxTextAttachmentBytes,
  type DocumentMediaType,
} from '@agent-workbench/protocol/attachments'

/** 文档解析只接收内存字节，在有内存限制的 Worker 内运行；不执行文档脚本，不是 OS 沙箱。 */
export async function readDocument(data: Buffer, mediaType: DocumentMediaType): Promise<string> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(
      new URL(
        import.meta.url.endsWith('.ts') ? './document-worker.ts' : './document-worker.js',
        import.meta.url
      ),
      {
        workerData: { data, mediaType },
        env: {},
        execArgv: [],
        resourceLimits: { maxOldGenerationSizeMb: 96, maxYoungGenerationSizeMb: 16 },
      }
    )
    let settled = false
    const finish = (error?: Error, result?: string) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      void worker.terminate()
      if (error) reject(error)
      else resolve(result!)
    }
    const timer = setTimeout(() => finish(Error('文档解析超时')), 15000)
    worker.once('message', (value: unknown) => {
      if (
        typeof value === 'string' &&
        value.trim() &&
        !value.includes('\0') &&
        Buffer.byteLength(value) <= maxTextAttachmentBytes
      )
        finish(undefined, value)
      else if (
        value &&
        typeof value === 'object' &&
        'error' in value &&
        typeof value.error === 'string'
      )
        finish(Error(value.error))
      else finish(Error('文档为空、无可提取文字或超过文本上限'))
    })
    worker.once('error', () => finish(Error('文档无法安全解析')))
    worker.once('exit', () => finish(Error('文档解析提前结束')))
  })
}
