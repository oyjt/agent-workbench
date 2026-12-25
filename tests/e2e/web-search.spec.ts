import { test, expect } from '@playwright/test'
import { freshBrowserSession } from '../fixtures/browser-session.ts'
test('联网模式、工具目录、搜索审批及来源刷新恢复', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeEnabled({ timeout: 30000 })
  await page.getByRole('button', { name: '工具管理' }).click()
  await expect(page.getByText('web_search', { exact: true })).toBeVisible()
  await expect(page.getByText('ask_user', { exact: true })).toBeVisible()
  await expect(page.getByText('search_memory', { exact: true })).toBeVisible()
  await expect(page.getByText('artifact_create', { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: '设置', exact: true }).click()
  await page.getByRole('button', { name: '联网搜索', exact: true }).click()
  await expect(page.getByLabel('搜索服务')).toHaveValue('searxng')
  await page.getByRole('button', { name: '测试连接' }).click()
  await expect(page.getByText('搜索服务已返回有效结果')).toBeVisible()
  await page.keyboard.press('Escape')
  await page.getByRole('combobox', { name: '联网搜索模式' }).selectOption('on')
  await page.getByRole('textbox', { name: '输入消息' }).fill('联网检索资料')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByText('工具审批：web_search')).toBeVisible()
  await page.getByRole('button', { name: '批准', exact: true }).click()
  await expect(page.getByRole('link', { name: /E2E 来源/ })).toHaveAttribute(
    'href',
    'https://example.com/source'
  )
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeEnabled()
  await page.reload()
  await expect(page.getByRole('link', { name: /E2E 来源/ })).toHaveAttribute(
    'href',
    'https://example.com/source'
  )
  await page.getByRole('combobox', { name: '联网搜索模式' }).selectOption('off')
  await page.getByRole('textbox', { name: '输入消息' }).fill('联网检索但关闭')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeEnabled()
  await expect(page.getByText('工具审批：web_search')).toHaveCount(0)
})
