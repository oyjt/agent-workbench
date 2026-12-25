import { parentPort, workerData } from 'node:worker_threads'
import { dirname, posix, sep } from 'node:path'
import { createRequire } from 'node:module'
import { SaxesParser, type SaxesTagNS } from 'saxes'
import { fromBuffer, type Entry, type ZipFile } from 'yauzl'
import {
  maxTextAttachmentBytes,
  documentMediaTypes,
  type DocumentMediaType,
} from '@agent-workbench/protocol/attachments'

const maxEntryBytes = 8 * 1024 * 1024
const maxExpandedBytes = 32 * 1024 * 1024
const maxEntries = 512
const maxPdfPages = 50
const maxSheets = 32

class DocumentLimit extends Error {}
const invalid = () => new DocumentLimit('文档损坏、格式不符或包含不支持的结构')
const exceeded = () => new DocumentLimit('文档内容超过安全提取上限')
const add = (text: string, value: string) => {
  if (Buffer.byteLength(text) + Buffer.byteLength(value) > maxTextAttachmentBytes) throw exceeded()
  return text + value
}

async function readPdf(data: Uint8Array) {
  if (!Buffer.from(data.subarray(0, 5)).equals(Buffer.from('%PDF-'))) throw invalid()
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const task = getDocument({
    data,
    verbosity: 0,
    cMapUrl:
      dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')) +
      sep +
      'cmaps' +
      sep,
    standardFontDataUrl:
      dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')) +
      sep +
      'standard_fonts' +
      sep,
    useWorkerFetch: false,
    useSystemFonts: false,
    disableFontFace: true,
    enableXfa: false,
    useWasm: false,
    stopAtErrors: true,
  })
  try {
    const pdf = await task.promise
    if (pdf.numPages > maxPdfPages) throw exceeded()
    let text = ''
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i)
      const content = await page.getTextContent()
      let pageText = ''
      for (const item of content.items) {
        if ('str' in item) pageText = add(pageText, item.str + (item.hasEOL ? '\n' : ' '))
      }
      page.cleanup()
      if (pageText.trim()) text = add(text, `[第 ${i} 页]\n${pageText.trim()}\n`)
    }
    return text.trim()
  } finally {
    await task.destroy()
  }
}

/** 先枚举 ZIP 中央目录并限制全部声明大小，仅按需读取 XML，绝不解包到磁盘。 */
async function openPackage(data: Buffer): Promise<{ zip: ZipFile; entries: Map<string, Entry> }> {
  if (data.readUInt32LE(0) !== 0x04034b50) throw invalid()
  const zip = await new Promise<ZipFile>((resolve, reject) =>
    fromBuffer(
      data,
      { lazyEntries: true, autoClose: false, strictFileNames: true, validateEntrySizes: true },
      (err, file) => (err || !file ? reject(invalid()) : resolve(file))
    )
  )
  const entries = new Map<string, Entry>()
  let total = 0
  try {
    await new Promise<void>((resolve, reject) => {
      if (zip.entryCount > maxEntries) return reject(exceeded())
      zip.once('error', reject)
      zip.once('end', resolve)
      zip.on('entry', (entry: Entry) => {
        const name = entry.fileName
        total += entry.uncompressedSize
        if (
          entries.size >= maxEntries ||
          total > maxExpandedBytes ||
          entry.uncompressedSize > maxEntryBytes
        )
          return reject(exceeded())
        if (
          entries.has(name) ||
          name.includes('\\') ||
          name.includes('\0') ||
          name.startsWith('/') ||
          name.split('/').some((p) => p === '..' || p === '.') ||
          (entry.generalPurposeBitFlag & 1) !== 0 ||
          ((entry.externalFileAttributes >>> 16) & 0xf000) === 0xa000
        )
          return reject(invalid())
        entries.set(name, entry)
        zip.readEntry()
      })
      zip.readEntry()
    })
    return { zip, entries }
  } catch (error) {
    zip.close()
    throw error
  }
}
async function xmlPart(zip: ZipFile, entries: Map<string, Entry>, path: string) {
  const entry = entries.get(path)
  if (!entry || path.endsWith('/')) throw invalid()
  const stream = await new Promise<NodeJS.ReadableStream>((resolve, reject) =>
    zip.openReadStream(entry, (error, readable) =>
      error || !readable ? reject(invalid()) : resolve(readable)
    )
  )
  let bytes = 0
  const chunks: Buffer[] = []
  for await (const chunk of stream) {
    const buffer = Buffer.from(chunk)
    bytes += buffer.length
    if (bytes > maxEntryBytes || bytes > entry.uncompressedSize) throw exceeded()
    chunks.push(buffer)
  }
  if (bytes !== entry.uncompressedSize) throw invalid()
  const contents = Buffer.concat(chunks)
  const encoding =
    contents[0] === 0xff && contents[1] === 0xfe
      ? 'utf-16le'
      : contents[0] === 0xfe && contents[1] === 0xff
        ? 'utf-16be'
        : 'utf-8'
  return new TextDecoder(encoding, { fatal: true }).decode(contents)
}

function parseXml(
  xml: string,
  handlers: {
    open?: (tag: SaxesTagNS) => void
    close?: (tag: SaxesTagNS) => void
    text?: (text: string) => void
  }
) {
  const parser = new SaxesParser({ xmlns: true })
  let depth = 0,
    count = 0
  parser.on('doctype', () => {
    throw invalid()
  })
  parser.on('error', () => {
    throw invalid()
  })
  parser.on('opentag', (tag) => {
    if (++depth > 128 || ++count > 500_000) throw exceeded()
    handlers.open?.(tag)
  })
  parser.on('closetag', (tag) => {
    depth--
    handlers.close?.(tag)
  })
  parser.on('text', (text) => handlers.text?.(text))
  parser.on('cdata', (text) => handlers.text?.(text))
  parser.write(xml).close()
}
const attr = (tag: SaxesTagNS, name: string) =>
  Object.values(tag.attributes).find((a) => a.local === name)?.value
const word = (tag: SaxesTagNS) =>
  [
    'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
    'http://purl.oclc.org/ooxml/wordprocessingml/main',
  ].includes(tag.uri)
const sheet = (tag: SaxesTagNS) =>
  [
    'http://schemas.openxmlformats.org/spreadsheetml/2006/main',
    'http://purl.oclc.org/ooxml/spreadsheetml/main',
  ].includes(tag.uri)

async function readDocx(zip: ZipFile, entries: Map<string, Entry>) {
  let text = '',
    active = false,
    root = false
  parseXml(await xmlPart(zip, entries, 'word/document.xml'), {
    open: (tag) => {
      if (!word(tag)) return
      if (tag.local === 'document') root = true
      if (tag.local === 't') active = true
      if (tag.local === 'tab') text = add(text, '\t')
      if (tag.local === 'br') text = add(text, '\n')
    },
    text: (v) => {
      if (active) text = add(text, v)
    },
    close: (tag) => {
      if (!word(tag)) return
      if (tag.local === 't') active = false
      if (tag.local === 'p') text = add(text, '\n')
      if (tag.local === 'tc') text = add(text, '\t')
      if (tag.local === 'tr') text = add(text, '\n')
    },
  })
  if (!root) throw invalid()
  return text.trim()
}

async function readXlsx(zip: ZipFile, entries: Map<string, Entry>) {
  const shared: string[] = []
  if (entries.has('xl/sharedStrings.xml')) {
    let value = '',
      active = false,
      inside = false
    parseXml(await xmlPart(zip, entries, 'xl/sharedStrings.xml'), {
      open: (tag) => {
        if (!sheet(tag)) return
        if (tag.local === 'si') {
          inside = true
          value = ''
        }
        if (tag.local === 't' && inside) active = true
      },
      text: (v) => {
        if (active) value = add(value, v)
      },
      close: (tag) => {
        if (!sheet(tag)) return
        if (tag.local === 't') active = false
        if (tag.local === 'si') {
          if (shared.length >= 16000) throw exceeded()
          shared.push(value)
          inside = false
        }
      },
    })
  }
  const tabs: { name: string; id: string }[] = []
  parseXml(await xmlPart(zip, entries, 'xl/workbook.xml'), {
    open: (tag) => {
      if (sheet(tag) && tag.local === 'sheet') {
        const name = attr(tag, 'name'),
          id = attr(tag, 'id')
        if (!name || !id || tabs.length >= maxSheets) throw exceeded()
        tabs.push({ name, id })
      }
    },
  })
  if (!tabs.length) throw invalid()
  const paths = new Map<string, string>()
  parseXml(await xmlPart(zip, entries, 'xl/_rels/workbook.xml.rels'), {
    open: (tag) => {
      if (
        tag.local !== 'Relationship' ||
        tag.uri !== 'http://schemas.openxmlformats.org/package/2006/relationships'
      )
        return
      if (!attr(tag, 'Type')?.endsWith('/worksheet')) return
      const id = attr(tag, 'Id'),
        target = attr(tag, 'Target')
      if (!id || !target || attr(tag, 'TargetMode') === 'External' || paths.has(id)) throw invalid()
      const path = target.startsWith('/') ? target.slice(1) : posix.join('xl', target)
      if (!/^xl\/worksheets\/[A-Za-z0-9._-]+\.xml$/.test(path) || !entries.has(path))
        throw invalid()
      paths.set(id, path)
    },
  })
  let text = ''
  for (const tab of tabs) {
    const path = paths.get(tab.id)
    if (!path) throw invalid()
    text = add(text, `[工作表：${tab.name}]\n`)
    let column = '',
      type = '',
      value = '',
      active = false,
      formula = false,
      row = '',
      inCell = false
    parseXml(await xmlPart(zip, entries, path), {
      open: (tag) => {
        if (!sheet(tag)) return
        if (tag.local === 'row') row = ''
        if (tag.local === 'c') {
          column = attr(tag, 'r') ?? ''
          type = attr(tag, 't') ?? ''
          value = ''
          formula = false
          inCell = true
        }
        if (inCell && (tag.local === 'v' || (type === 'inlineStr' && tag.local === 't')))
          active = true
        if (inCell && tag.local === 'f') formula = true
      },
      text: (v) => {
        if (active) value = add(value, v)
      },
      close: (tag) => {
        if (!sheet(tag)) return
        if (tag.local === 'v' || tag.local === 't') active = false
        if (tag.local === 'c') {
          inCell = false
          if (type === 's') {
            if (!/^\d+$/.test(value) || shared[Number(value)] === undefined) throw invalid()
            value = shared[Number(value)]
          }
          if (type === 'b') value = value === '1' ? 'TRUE' : 'FALSE'
          if (formula && !value) value = '[公式无缓存结果]'
          if (value)
            row = add(row, (column ? column + ': ' : '') + value.replace(/\r?\n/g, ' ') + '\t')
        }
        if (tag.local === 'row' && row) text = add(text, row.trimEnd() + '\n')
      },
    })
  }
  return text.trim()
}
async function readOoxml(data: Buffer, type: DocumentMediaType) {
  const { zip, entries } = await openPackage(data)
  try {
    const expected =
      type === documentMediaTypes.docx
        ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'
        : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml'
    const partName = type === documentMediaTypes.docx ? '/word/document.xml' : '/xl/workbook.xml'
    let found = false
    parseXml(await xmlPart(zip, entries, '[Content_Types].xml'), {
      open: (tag) => {
        if (
          tag.local === 'Override' &&
          attr(tag, 'ContentType') === expected &&
          attr(tag, 'PartName') === partName
        )
          found = true
        if (attr(tag, 'ContentType')?.toLowerCase().includes('macroenabled')) throw invalid()
      },
    })
    if (!found || [...entries.keys()].some((name) => /(?:^|\/)vbaProject\.bin$/i.test(name)))
      throw invalid()
    return type === documentMediaTypes.docx
      ? await readDocx(zip, entries)
      : await readXlsx(zip, entries)
  } finally {
    zip.close()
  }
}

try {
  const { data, mediaType } = workerData as { data: Uint8Array; mediaType: DocumentMediaType }
  const text =
    mediaType === documentMediaTypes.pdf
      ? await readPdf(data)
      : await readOoxml(Buffer.from(data), mediaType)
  parentPort?.postMessage(text)
} catch (error) {
  parentPort?.postMessage({
    error:
      error instanceof DocumentLimit ? error.message : '文档无法解析（可能已加密、损坏或不受支持）',
  })
}
