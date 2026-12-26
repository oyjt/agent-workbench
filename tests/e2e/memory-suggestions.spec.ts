import { test, expect } from '@playwright/test'
import { join } from 'node:path'
import { freshBrowserSession } from '../fixtures/browser-session.ts'

test('记忆规则建议显示真实用户来源，编辑确认保存后重新加载保留来源', async ({ page }) => {
  await page.goto('/')
  await freshBrowserSession(page)
  const input = page.getByRole('textbox', { name: '输入消息' })
  await input.fill('请记住：本项目的开发文档优先采用中文。')
  await page.getByRole('button', { name: '发送消息' }).click()
  await expect(page.getByText('任务完成：已处理', { exact: true })).toBeVisible()
  await expect(input).toBeEnabled()
  await page.getByRole('button', { name: '输入工具菜单' }).click()
  await page.getByRole('menuitem', { name: '记忆', exact: true }).click()
  const modal = page.getByRole('dialog', { name: '跨会话记忆' })
  await modal.getByRole('button', { name: '查找建议' }).click()
  await expect(modal.getByRole('textbox', { name: '建议内容' })).toHaveValue(
    '本项目的开发文档优先采用中文。'
  )
  await expect(modal.locator('blockquote')).toHaveText('请记住：本项目的开发文档优先采用中文。')
  await modal.getByRole('button', { name: '忽略', exact: true }).click()
  await expect(modal.getByRole('textbox', { name: '建议内容' })).toHaveCount(0)
  await modal.getByRole('button', { name: '查找建议' }).click()
  await modal.getByRole('textbox', { name: '建议内容' }).fill('本项目 README 与开发文档使用中文。')
  if (process.env.AW_SCREENSHOTS)
    await page.screenshot({ path: join(process.env.AW_SCREENSHOTS, 'p1-c-memory-confirm.png') })
  const saved = page.waitForResponse(
    (res) => res.request().method() === 'POST' && res.url().endsWith('/memory/suggestions/confirm')
  )
  await modal.getByRole('button', { name: '确认保存到记忆' }).click()
  expect((await saved).ok()).toBe(true)
  await expect(modal.getByText('本项目 README 与开发文档使用中文。', { exact: true })).toBeVisible()
  await expect(modal.getByText(/规则建议 · 用户确认保存/)).toBeVisible()
  await modal.getByRole('button', { name: '关闭', exact: true }).click()
  await page.reload()
  await page.getByRole('button', { name: '输入工具菜单' }).click()
  await page.getByRole('menuitem', { name: '记忆', exact: true }).click()
  await expect(modal.getByText('本项目 README 与开发文档使用中文。', { exact: true })).toBeVisible()
  await expect(modal.getByText(/规则建议 · 用户确认保存/)).toBeVisible()
  await modal.getByRole('button', { name: '查找建议' }).click()
  await expect(modal.getByText('暂无未处理建议。你仍可手动添加记忆。')).toBeVisible()
  if (process.env.AW_SCREENSHOTS)
    await page.screenshot({ path: join(process.env.AW_SCREENSHOTS, 'p1-c-memory-saved.png') })
})
