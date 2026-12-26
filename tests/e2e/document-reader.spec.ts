import { test, expect } from '@playwright/test'
import { freshBrowserSession } from '../fixtures/browser-session.ts'
import { docxFixture, pdfFixture } from '../fixtures/documents.ts'

test('PDF 与 DOCX 文件选择、文本预览、刷新及重新编辑分支', async ({ page }) => {
  // 冷启动 PDF.js Worker + 两次实际会话写入，避免慢 CI 与全套浏览器测试争用时误超时。
  test.setTimeout(90_000)
  await page.goto('/')
  await freshBrowserSession(page)
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeEnabled({ timeout: 30_000 })
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息', { timeout: 30_000 })
  await page.getByLabel('选择附件').setInputFiles([
    { name: '报告.pdf', mimeType: 'application/pdf', buffer: pdfFixture() },
    {
      name: '记录.docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      buffer: docxFixture(),
    },
  ])
  await expect(page.getByRole('button', { name: '移除附件 报告.pdf' })).toBeVisible()
  await page.getByRole('textbox', { name: '输入消息' }).fill('阅读文档')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByText('任务完成：已处理', { exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeEnabled()
  await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  await page.reload()
  await page.getByText(/报告\.pdf ·/).click()
  await expect(page.getByText(/Real PDF document/)).toBeVisible()
  await page.getByText(/记录\.docx ·/).click()
  await expect(page.getByText(/文档内容 & DOCX/)).toBeVisible()
  const entry = page.locator('article[data-role="user"]').filter({ hasText: '阅读文档' })
  await entry.hover()
  await entry.getByRole('button', { name: '编辑并创建分支' }).click()
  await expect(page.getByRole('button', { name: '移除附件 报告.pdf.txt' })).toBeVisible()
  await expect(page.getByRole('button', { name: '移除附件 记录.docx.txt' })).toBeVisible()
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByText('任务完成：已处理', { exact: true })).toBeVisible({ timeout: 30_000 })
})
