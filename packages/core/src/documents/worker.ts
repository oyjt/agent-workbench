import { parentPort, workerData } from 'node:worker_threads'
import { open } from 'node:fs/promises'
import {
  artifactMaxBinaryBytes,
  generateDocumentSchema,
  type GenerateDocument,
} from '@agent-workbench/protocol/artifacts'

class GenerationFailure extends Error {}
function fail(message: string): never {
  throw new GenerationFailure(message)
}

async function pdf(
  input: Extract<GenerateDocument, { format: 'pdf' }>,
  pdfFont?: string,
  pdfFace?: string
) {
  const { default: PDFDocument } = await import('pdfkit')
  const document = new PDFDocument({ size: 'A4', margin: 48, info: { Title: input.title } })
  const text = [input.title, ...input.paragraphs].join('\n')
  if (pdfFont) {
    // 字体路径只来源于管理员配置；文件须为有界常规字体，不允许模型指定。
    const handle = await open(pdfFont, 'r')
    let data: Buffer
    try {
      const info = await handle.stat()
      if (!info.isFile() || info.size <= 0 || info.size > 32 * 1024 * 1024)
        fail('PDF 字体文件不符合大小限制')
      data = await handle.readFile()
      if (data.length > 32 * 1024 * 1024) fail('PDF 字体文件不符合大小限制')
    } finally {
      await handle.close()
    }
    const { create } = await import('fontkit')
    const font = pdfFace ? create(data, pdfFace) : create(data)
    if (!font || !('hasGlyphForCodePoint' in font))
      fail('PDF 字体集合需要正确的 AGENT_DOCUMENT_PDF_FACE')
    for (const char of text)
      if (!/[\r\n\t]/.test(char) && !font.hasGlyphForCodePoint(char.codePointAt(0)!))
        fail('配置的 PDF 字体不支持部分字符，请选择对应字体')
    if (pdfFace) document.font(data, pdfFace)
    else document.font(data)
  } else {
    if (/[^\x20-\x7e\r\n\t]/.test(text))
      fail('PDF 非 ASCII 内容需要配置支持对应字符的 AGENT_DOCUMENT_PDF_FONT')
    document.font('Helvetica')
  }
  const result = new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    document.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > artifactMaxBinaryBytes)
        document.destroy(new GenerationFailure('生成文件超过 2 MiB'))
      else chunks.push(chunk)
    })
    document.once('error', reject)
    document.once('end', () => resolve(Buffer.concat(chunks)))
  })
  document.fontSize(20).text(input.title)
  document.moveDown()
  for (const paragraph of input.paragraphs) {
    document.fontSize(11).text(paragraph)
    document.moveDown(0.7)
  }
  document.end()
  return result
}

async function docx(input: Extract<GenerateDocument, { format: 'docx' }>) {
  const { Document, HeadingLevel, Paragraph, Packer, TextRun } = await import('docx')
  const document = new Document({
    title: input.title,
    sections: [
      {
        children: [
          new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun(input.title)] }),
          ...input.paragraphs.flatMap((paragraph) =>
            paragraph.split(/\r?\n/).map((line) => new Paragraph({ children: [new TextRun(line)] }))
          ),
        ],
      },
    ],
  })
  return Packer.toBuffer(document)
}
async function xlsx(input: Extract<GenerateDocument, { format: 'xlsx' }>) {
  const { default: writeXlsx } = await import('write-excel-file/node')
  const rows = input.rows.map((row) =>
    row.map((value) =>
      typeof value === 'string'
        ? { type: String, value }
        : typeof value === 'number'
          ? { type: Number, value }
          : typeof value === 'boolean'
            ? { type: Boolean, value }
            : null
    )
  )
  return writeXlsx(rows, { sheet: input.sheet }).toBuffer()
}

try {
  const {
    input: raw,
    pdfFont,
    pdfFace,
  } = workerData as { input: unknown; pdfFont?: string; pdfFace?: string }
  const input = generateDocumentSchema.parse(raw)
  const bytes =
    input.format === 'pdf'
      ? await pdf(input, pdfFont, pdfFace)
      : input.format === 'docx'
        ? await docx(input)
        : await xlsx(input)
  if (bytes.byteLength === 0 || bytes.byteLength > artifactMaxBinaryBytes)
    fail('生成文件超过 2 MiB 或为空')
  parentPort?.postMessage(bytes)
} catch (error) {
  // 库错误可能包含本机配置路径；只返回明确、安全的预定义诊断。
  parentPort?.postMessage({
    error:
      error instanceof GenerationFailure
        ? error.message
        : '文档生成失败，请检查格式、内容和本地字体配置',
  })
}
