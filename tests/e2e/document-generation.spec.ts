import { test, expect } from '@playwright/test'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { freshBrowserSession } from '../fixtures/browser-session.ts'
import { readDocument } from '../../packages/core/src/agent/document-reader.ts'
import { documentMediaTypes } from '@agent-workbench/protocol/attachments'

test('真实加载文档 Skill、工具审批和三类实际二进制下载；无文本伪装或跨会话泄露', async ({
  page,
}) => {
  await page.goto('/')
  await freshBrowserSession(page)
  const prompt = page.getByRole('textbox', { name: '输入消息' })
  const session = await page.evaluate(() => localStorage.getItem('aw-session'))
  const root = '/api/sessions/' + session + '/artifacts'
  const evidence = process.env.AW_SCREENSHOTS
  if (evidence) await mkdir(evidence, { recursive: true })
  const cases = [
    {
      format: 'PDF',
      name: 'Delivery.pdf',
      mediaType: documentMediaTypes.pdf,
      expected: 'Delivery report',
    },
    {
      format: 'DOCX',
      name: '交付报告.docx',
      mediaType: documentMediaTypes.docx,
      expected: '研发交付报告',
    },
    {
      format: 'XLSX',
      name: '任务清单.xlsx',
      mediaType: documentMediaTypes.xlsx,
      expected: 'A2: 测试',
    },
  ] as const
  for (const [index, entry] of cases.entries()) {
    await prompt.fill('生成真实文档' + entry.format)
    await page.getByRole('button', { name: '发送消息' }).click()
    const approval = page
      .getByRole('region', { name: '工具审批：artifact_generate_document' })
      .last()
    await expect(approval.getByRole('button', { name: '批准', exact: true })).toBeVisible({
      timeout: 15000,
    })
    await expect(approval).toContainText(entry.name)
    expect(await (await page.request.get(root)).json()).toHaveLength(index)
    if (evidence && index === 0)
      await page.screenshot({ path: join(evidence, 'document-approval.png') })
    await approval.getByRole('button', { name: '批准', exact: true }).click()
    await expect(page.locator('#send')).toHaveAccessibleName('发送消息', { timeout: 25000 })
    await expect(page.getByText('任务完成：已处理', { exact: true }).last()).toBeVisible()
  }
  const files = (await (await page.request.get(root)).json()) as {
    id: string
    name: string
    size: number
    mediaType: string
  }[]
  expect(files).toHaveLength(3)
  await page.getByRole('button', { name: '会话产物' }).click()
  for (const entry of cases) {
    await page.getByRole('button', { name: entry.name }).click()
    await expect(page.getByLabel('二进制文档')).toContainText('格式与内容已校验')
    await expect(page.getByRole('button', { name: '编辑', exact: true })).toHaveCount(0)
    await expect(page.getByLabel('产物正文')).toHaveCount(0)
    await expect(page.getByLabel('产物版本历史')).toHaveCount(0)
    await expect(page.getByRole('button', { name: /引用 v\d+ 到输入框/ })).toHaveCount(0)
    const item = files.find((file) => file.name === entry.name)!
    const response = await page.request.get(root + '/' + item.id)
    expect(await response.json()).toMatchObject({
      id: item.id,
      mediaType: entry.mediaType,
      size: item.size,
    })
    expect(await response.json()).not.toHaveProperty('content')
    const endpoint = root + '/' + item.id + '/download'
    const direct = await page.request.get(endpoint)
    expect(direct.headers()['content-type']).toBe(entry.mediaType)
    expect(direct.headers()['content-disposition']).toContain('attachment')
    expect(direct.headers()['x-content-type-options']).toBe('nosniff')
    expect(direct.headers()['content-security-policy']).toContain('sandbox')
    const download = page.waitForEvent('download')
    await page.getByRole('link', { name: '下载' }).click()
    const file = await download
    expect(file.suggestedFilename()).toBe(entry.name)
    const bytes = await readFile(await file.path(), 'binary')
    const data = Buffer.from(bytes, 'binary')
    expect(data.length).toBe(item.size)
    expect(createHash('sha256').update(data).digest('hex')).toBe(
      createHash('sha256')
        .update(await direct.body())
        .digest('hex')
    )
    expect(await readDocument(data, entry.mediaType)).toContain(entry.expected)
    expect(
      (
        await page.request.post(root + '/' + item.id, {
          data: { expectedVersion: 1, content: 'fake' },
        })
      ).status()
    ).toBe(409)
    if (evidence) {
      await writeFile(join(evidence, 'browser-' + entry.name), data)
      await page.screenshot({
        path: join(evidence, 'document-' + entry.format.toLowerCase() + '.png'),
      })
    }
  }
  await page.reload()
  await page.getByRole('button', { name: '会话产物' }).click()
  await page.getByRole('button', { name: '交付报告.docx' }).click()
  await expect(page.getByLabel('二进制文档')).toBeVisible()
  const other = (await (await page.request.post('/api/sessions', { data: {} })).json()) as {
    id: string
  }
  expect(
    (
      await page.request.get(
        '/api/sessions/' + other.id + '/artifacts/' + files[0].id + '/download'
      )
    ).ok()
  ).toBe(false)
})
