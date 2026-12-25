import { expect, it } from 'vitest'
import { prepareUserContent, inspectUserMessage } from '@agent-workbench/core/agent/attachments'
import { docxFixture, xlsxFixture, pdfFixture, zipFixture } from './fixtures/documents.ts'

const payload = (name: string, data: Buffer) => ({ name, data: data.toString('base64') })

it('实际 PDF、DOCX、XLSX 解析成有来源的纯文本，不传送原始二进制', async () => {
  const files = [
    payload('report.pdf', pdfFixture()),
    payload('notes.docx', docxFixture()),
    payload('budget.xlsx', xlsxFixture()),
  ]
  const content = await prepareUserContent('阅读三个文档', files, false)
  const serialized = JSON.stringify(content)
  expect(serialized).toContain('Real PDF document')
  expect(serialized).toContain('文档内容 & DOCX')
  expect(serialized).toContain('表格单元格')
  expect(serialized).toContain('工作表：数据')
  expect(serialized).toContain('A1: 商品名称')
  expect(serialized).toContain('B2: 42')
  expect(serialized).not.toContain('SUM(10,32)')
  for (const file of files) expect(serialized).not.toContain(file.data)
  const reconstructed = inspectUserMessage({ role: 'user', content })
  expect(reconstructed.attachments.map((a) => [a.name, a.extracted])).toEqual(
    files.map((f) => [f.name, true])
  )
  expect(reconstructed.payloads.map((p) => p.name)).toEqual(files.map((f) => f.name + '.txt'))
  const resent = await prepareUserContent('重新分析', reconstructed.payloads, false)
  expect(JSON.stringify(resent)).toContain('B2: 42')
}, 60_000)

it('CSV 继续使用安全 UTF-8 文本路径', async () => {
  const content = await prepareUserContent(
    '读取表格',
    [payload('table.csv', Buffer.from('项目,数量\n茶,2'))],
    false
  )
  expect(JSON.stringify(content)).toContain('项目,数量')
  expect(inspectUserMessage({ role: 'user', content }).payloads[0].name).toBe('table.csv')
})

it('拒绝伪造格式、XML 外部实体、过量解压和超长抽取', async () => {
  await expect(
    prepareUserContent('阅读', [payload('fake.pdf', Buffer.from('not pdf'))], false)
  ).rejects.toThrow()
  await expect(
    prepareUserContent('阅读', [payload('fake.xlsx', docxFixture())], false)
  ).rejects.toThrow()
  const malicious = docxFixture(
    '<!DOCTYPE w:document [<!ENTITY xx SYSTEM "file:///etc/passwd">]><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>&xx;</w:t></w:r></w:p></w:body></w:document>'
  )
  await expect(
    prepareUserContent('阅读', [payload('xxe.docx', malicious)], false)
  ).rejects.toThrow()
  await expect(
    prepareUserContent(
      '阅读',
      [payload('bomb.docx', docxFixture(undefined, 9 * 1024 * 1024))],
      false
    )
  ).rejects.toThrow('安全提取上限')
  // 真实高压缩比的 ZIP 数据（压缩大小小于附件上限，但声明展开值超过单项上限）。
  const actualBomb = zipFixture({ 'huge.xml': 'a'.repeat(9 * 1024 * 1024) })
  expect(actualBomb.length).toBeLessThan(2 * 1024 * 1024)
  await expect(
    prepareUserContent('阅读', [payload('real-bomb.docx', actualBomb)], false)
  ).rejects.toThrow('安全提取上限')
  const long = docxFixture(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>' +
      'a'.repeat(33 * 1024) +
      '</w:t></w:r></w:p></w:body></w:document>'
  )
  await expect(prepareUserContent('阅读', [payload('long.docx', long)], false)).rejects.toThrow(
    '安全提取上限'
  )
}, 60_000)
