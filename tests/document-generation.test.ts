import { expect, it } from 'vitest'
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { MockLanguageModelV4 } from 'ai/test'
import { simulateReadableStream } from 'ai'
import { AppStore } from '@agent-workbench/core/storage/index'
import { streamChat, type Environment } from '@agent-workbench/core/agent/chat'
import { guardedTools } from '@agent-workbench/core/tools/effect-guard'
import { permission } from '@agent-workbench/core/policy/index'
import { discoverSkills } from '@agent-workbench/core/skills/index'
import {
  generateDocumentSchema,
  artifactCreateSchema,
  artifactMaxBinaryBytes,
} from '@agent-workbench/protocol/artifacts'
import { documentMediaTypes } from '@agent-workbench/protocol/attachments'
import { generateDocument } from '../packages/core/src/documents/generate.ts'
import { readDocument } from '../packages/core/src/agent/document-reader.ts'
import { artifactTools } from '../packages/core/src/tools/artifacts.ts'
import {
  createDocumentArtifact,
  listArtifacts,
  readArtifact,
  readArtifactDownload,
  updateArtifact,
} from '../packages/core/src/storage/artifacts.ts'

const pdfInput = {
  format: 'pdf',
  name: 'Delivery.pdf',
  title: 'Delivery report',
  paragraphs: ['Checked 12 tasks.', 'All accepted.'],
} as const
const docxInput = {
  format: 'docx',
  name: '交付报告.docx',
  title: '研发交付报告',
  paragraphs: ['功能已验证。', '第二段 <script>不是代码</script>'],
} as const
const xlsxInput = {
  format: 'xlsx',
  name: '任务清单.xlsx',
  sheet: '交付清单',
  rows: [
    ['任务', '数量', '通过'],
    ['测试', 12, true],
    ['=1+1', '+2', '-3'],
    ['@SUM(1)', null, false],
  ],
} as const
const normalized = (text: string) => text.replace(/\s+/gu, '')
const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 2, text: 2, reasoning: 0 },
}
const environment: Environment = { tools: {}, policy: {}, close: async () => {} }

/** 仅对本测试生成的有界 ZIP 读取中央目录、解压 XML；不是生产文件解析器。 */
function trustedZipXml(data: Buffer) {
  const entries = new Map<string, string>()
  const eocd = data.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  expect(eocd).toBeGreaterThan(0)
  const count = data.readUInt16LE(eocd + 10)
  let offset = data.readUInt32LE(eocd + 16)
  for (let i = 0; i < count; i++) {
    expect(data.readUInt32LE(offset)).toBe(0x02014b50)
    const nameLength = data.readUInt16LE(offset + 28),
      extra = data.readUInt16LE(offset + 30),
      comment = data.readUInt16LE(offset + 32)
    const name = data.toString('utf8', offset + 46, offset + 46 + nameLength)
    const compressed = data.readUInt32LE(offset + 20),
      local = data.readUInt32LE(offset + 42)
    const start = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28)
    const bytes = data.subarray(start, start + compressed)
    if (/\.(?:xml|rels)$/.test(name))
      entries.set(
        name,
        (data.readUInt16LE(offset + 10) === 8 ? inflateRawSync(bytes) : bytes).toString('utf8')
      )
    offset += 46 + nameLength + extra + comment
  }
  return entries
}

it('实际生成、独立读取 PDF/DOCX/XLSX，Office 内容及单元格不执行脚本或公式', async () => {
  for (const input of [pdfInput, docxInput, xlsxInput]) {
    const file = await generateDocument(input, {})
    expect(file.mediaType).toBe(documentMediaTypes[input.format])
    expect(file.bytes.length).toBeGreaterThan(100)
    expect(file.bytes.length).toBeLessThanOrEqual(artifactMaxBinaryBytes)
    const text = await readDocument(file.bytes, file.mediaType)
    if (input.format === 'pdf') {
      expect(file.bytes.subarray(0, 5).toString()).toBe('%PDF-')
      expect(normalized(text)).toContain('DeliveryreportChecked12tasks.Allaccepted.')
    } else {
      expect(file.bytes.readUInt32LE(0)).toBe(0x04034b50)
      const xml = trustedZipXml(file.bytes)
      expect([...xml.keys()].some((name) => /vba|externalLink/i.test(name))).toBe(false)
      expect(
        [...xml]
          .filter(([name]) => name.endsWith('.rels'))
          .map(([, part]) => part)
          .join('')
      ).not.toMatch(/TargetMode="External"/i)
      if (input.format === 'docx') {
        expect(normalized(text)).toContain(
          '研发交付报告功能已验证。第二段<script>不是代码</script>'
        )
        expect(xml.get('word/document.xml')).toContain('&lt;script&gt;')
      } else {
        expect(text).toContain('A2: 测试')
        expect(text).toContain('B2: 12')
        expect(text).toContain('C2: TRUE')
        expect(text).toContain('A3: =1+1')
        expect(text).toContain('B3: +2')
        expect(text).toContain('C3: -3')
        expect(text).toContain('A4: @SUM(1)')
        expect(text).toContain('C4: FALSE')
        expect([...xml.values()].join('')).not.toMatch(/<f(?:\s|>)/)
      }
    }
    if (process.env.AW_DOCUMENT_EVIDENCE)
      await writeFile(join(process.env.AW_DOCUMENT_EVIDENCE, input.name), file.bytes)
  }
}, 30000)

it('PDF 非 ASCII 必须有可信管理员字体；本地存在 Noto 时实际验证中文 PDF', async () => {
  const input = {
    format: 'pdf',
    name: '中文交付.pdf',
    title: '中文交付报告',
    paragraphs: ['开发完成，测试通过。'],
  }
  await expect(generateDocument(input, {})).rejects.toThrow('AGENT_DOCUMENT_PDF_FONT')
  const font = '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc'
  let available = true
  try {
    await access(font)
  } catch {
    available = false
  }
  if (available) {
    const file = await generateDocument(input, {
      AGENT_DOCUMENT_PDF_FONT: font,
      AGENT_DOCUMENT_PDF_FACE: 'NotoSansCJKsc-Regular',
    })
    expect(normalized(await readDocument(file.bytes, file.mediaType))).toContain(
      '中文交付报告开发完成，测试通过。'
    )
    if (process.env.AW_DOCUMENT_EVIDENCE)
      await writeFile(join(process.env.AW_DOCUMENT_EVIDENCE, input.name), file.bytes)
  }
  await expect(
    generateDocument(input, { AGENT_DOCUMENT_PDF_FONT: '/unavailable-font.otf' })
  ).rejects.toThrow('字体配置')
}, 30000)

it('拒绝任意路径、扩展名不符、宏/公式对象、超大、文本伪造及取消', async () => {
  expect(artifactCreateSchema.safeParse({ name: 'fake.pdf', content: 'not pdf' }).success).toBe(
    false
  )
  for (const input of [
    { ...pdfInput, name: '../file.pdf' },
    { ...pdfInput, name: 'file.docx' },
    { ...pdfInput, paragraphs: ['x'.repeat(4097)] },
    { ...pdfInput, paragraphs: Array.from({ length: 100 }, () => 'x'.repeat(300)) },
    { ...xlsxInput, rows: [[{ formula: 'WEBSERVICE("https://evil.example")' }]] },
    { ...xlsxInput, rows: [Array.from({ length: 25 }, () => 1)] },
    { ...xlsxInput, sheet: 'bad/sheet' },
    { ...docxInput, template: 'file:///etc/passwd' },
  ])
    expect(generateDocumentSchema.safeParse(input).success).toBe(false)
  await expect(generateDocument(pdfInput, {}, AbortSignal.abort())).rejects.toThrow()
})

it('真实 SDK 审批、拒绝、重开 SQLite、元数据读取、会话边界与二进制无法文本覆盖', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'aw-generated-documents-')),
    db = join(dir, 'db.sqlite')
  let store = new AppStore(db)
  const before = () =>
    new MockLanguageModelV4({
      doStream: async () => ({
        stream: simulateReadableStream({
          chunks: [
            {
              type: 'tool-call',
              toolCallId: 'generate-doc',
              toolName: 'artifact_generate_document',
              input: JSON.stringify(docxInput),
            },
            { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage },
          ],
        }),
      }),
    })
  const after = () =>
    new MockLanguageModelV4({
      doStream: async () => ({
        stream: simulateReadableStream({
          chunks: [
            { type: 'text-start', id: 't' },
            { type: 'text-delta', id: 't', delta: 'completed' },
            { type: 'text-end', id: 't' },
            { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage },
          ],
        }),
      }),
    })
  try {
    store.ensureSession('s', 'scope')
    let run = store.start('s', '实际生成文档')
    expect((await streamChat(store, run, before(), environment, 64000, () => {})).status).toBe(
      'awaiting'
    )
    expect(listArtifacts(store, 's')).toEqual([])
    expect(store.db.prepare('SELECT count(*) AS n FROM effects').get()?.n).toBe(0)
    store.decide('s', store.pending(run.id)[0].id, true)
    store.close()
    store = new AppStore(db)
    run = store.claim('s')
    expect((await streamChat(store, run, after(), environment, 64000, () => {})).status).toBe(
      'completed'
    )
    const [file] = listArtifacts(store, 's')
    expect(file.mediaType).toBe(documentMediaTypes.docx)
    expect(readArtifact(store, 's', file.id)).toMatchObject({
      id: file.id,
      mediaType: documentMediaTypes.docx,
    })
    expect(readArtifact(store, 's', file.id)).not.toHaveProperty('content')
    const download = readArtifactDownload(store, 's', file.id)
    if (!download.mediaType) throw Error('expected binary artifact')
    expect(download.bytes).toBeInstanceOf(Uint8Array)
    expect(store.db.prepare('SELECT typeof(content) AS type FROM artifacts').get()?.type).toBe(
      'blob'
    )
    expect(() =>
      updateArtifact(store, 's', file.id, { expectedVersion: 1, content: 'fake' })
    ).toThrow('二进制')
    store.close()
    store = new AppStore(db)
    const reopened = readArtifactDownload(store, 's', file.id)
    if (!reopened.mediaType) throw Error('expected binary artifact after reopen')
    expect(reopened.bytes).toEqual(download.bytes)
    store.ensureSession('other', 'scope')
    expect(() => readArtifactDownload(store, 'other', file.id)).toThrow()
    run = store.start('other', '拒绝')
    expect((await streamChat(store, run, before(), environment, 64000, () => {})).status).toBe(
      'awaiting'
    )
    store.decide('other', store.pending(run.id)[0].id, false)
    expect(
      (await streamChat(store, store.claim('other'), after(), environment, 64000, () => {})).status
    ).toBe('completed')
    expect(listArtifacts(store, 'other')).toEqual([])
    expect(listArtifacts(store, 's')).toHaveLength(1)
  } finally {
    store.close()
    await rm(dir, { recursive: true, force: true })
  }
}, 30000)

it('生成工具复用副作用账本，重复、未知结果、策略拒绝与技能真实加载', async () => {
  const skill = await discoverSkills(new URL('../skills', import.meta.url).pathname)
  expect(skill.metadata.some((item) => item.name === 'document-generation')).toBe(true)
  expect(await skill.preview('document-generation')).toContain('artifact_generate_document')
  const store = new AppStore()
  try {
    store.ensureSession('s', 'scope')
    const run = store.start('s', '生成')
    const definitions = artifactTools(store, run, {})
    expect(permission('artifact_generate_document', definitions, {})).toBe('ask')
    const options = { toolCallId: 'one', messages: [], context: {} }
    const guard = guardedTools(definitions, store, run.id, {}, new AbortController())
    const result = await guard.artifact_generate_document.execute!(pdfInput, options)
    expect(result).toMatchObject({ ok: true })
    expect(await guard.artifact_generate_document.execute!(pdfInput, options)).toEqual(result)
    expect(listArtifacts(store, 's')).toHaveLength(1)
    expect(() =>
      createDocumentArtifact(store, run, {
        name: 'fake.docx',
        mediaType: documentMediaTypes.pdf,
        bytes: new Uint8Array(4),
      })
    ).toThrow()
    const denied = guardedTools(
      definitions,
      store,
      run.id,
      { tools: { artifact_generate_document: 'deny' } },
      new AbortController()
    )
    await expect(
      denied.artifact_generate_document.execute!(docxInput, { ...options, toolCallId: 'deny' })
    ).rejects.toThrow('禁止')
    const uncertain = { ...docxInput, name: 'uncertain.docx' }
    store.claimEffect(run.id, 'uncertain', 'artifact_generate_document', uncertain)
    store.uncertainEffect(run.id, 'uncertain')
    await expect(
      guard.artifact_generate_document.execute!(uncertain, { ...options, toolCallId: 'uncertain' })
    ).rejects.toThrow('不确定')
    expect(listArtifacts(store, 's')).toHaveLength(1)
  } finally {
    store.close()
  }
}, 30000)
