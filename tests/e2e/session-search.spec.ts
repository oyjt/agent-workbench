import { test, expect } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import type { Session } from '@agent-workbench/protocol/api'

test('真实服务单次查询、原文安全高亮和旧页准确定位', async ({ page }) => {
  const query = '字面 [.*]'
  const make = async (title: string, content: string) => {
    const response = await page.request.post('/api/sessions/import?view=page', {
      data: {
        transcript: {
          version: 1,
          title,
          messages: Array.from({ length: 130 }, (_, i) => ({
            role: i % 2 ? 'assistant' : 'user',
            text: i === 4 ? content : '长消息 ' + title + ' 编号 ' + i,
          })),
        },
      },
    })
    expect(response.ok()).toBe(true)
    return (await response.json()) as Session
  }
  // 标题不重复 query，正文含实际 HTML 字符；多个真实匹配用于证明不产生 N+1 请求。
  const first = await make('历史定位测试 A', query + ' <img src=x onerror=alert(1)> 旧正文')
  await make('历史定位测试 B', query + ' 第二份正文')
  await make('历史定位测试 C', query + ' 第三份正文')
  await page.addInitScript((id) => localStorage.setItem('aw-session', id), first.id)
  await page.goto('/')
  await expect(page.locator('#messages > article')).toHaveCount(50)
  const requests: string[] = []
  page.on('request', (req) => {
    const url = new URL(req.url())
    if (url.pathname.startsWith('/api/sessions')) requests.push(url.pathname + url.search)
  })
  await page.keyboard.press('Control+k')
  await page.getByRole('combobox', { name: '搜索会话' }).fill(query)
  const option = page.getByRole('option', { name: '历史定位测试 A' })
  await expect(option.locator('mark')).toHaveText(query)
  await expect(option).toContainText('<img src=x onerror=alert(1)>')
  await expect(option.locator('img,script')).toHaveCount(0)
  await expect(page.getByRole('option', { name: '历史定位测试 B' }).locator('mark')).toHaveText(
    query
  )
  await expect(page.getByRole('option', { name: '历史定位测试 C' }).locator('mark')).toHaveText(
    query
  )
  expect(requests.filter((url) => url.startsWith('/api/sessions?q='))).toHaveLength(1)
  expect(requests.filter((url) => url.includes('/history?'))).toHaveLength(0)
  if (process.env.AW_SCREENSHOTS) {
    mkdirSync(process.env.AW_SCREENSHOTS, { recursive: true })
    await page.screenshot({ path: process.env.AW_SCREENSHOTS + '/session-search-highlight.png' })
  }
  const search = page.getByRole('combobox', { name: '搜索会话' })
  const results = page.getByRole('listbox', { name: '搜索结果' })
  await expect(search).toBeFocused()
  expect(await search.getAttribute('aria-controls')).toBe(await results.getAttribute('id'))
  const selected = results.getByRole('option', { selected: true })
  expect(await search.getAttribute('aria-activedescendant')).toBe(await selected.getAttribute('id'))
  const prior = await search.getAttribute('aria-activedescendant')
  await search.press('ArrowDown')
  await expect(search).not.toHaveAttribute('aria-activedescendant', prior!)
  await expect(search).toBeFocused()
  await expect
    .poll(() => search.getAttribute('aria-activedescendant'))
    .toBe(await selected.getAttribute('id'))
  // Navigate the same real highlighted target with keyboard rather than a programmatic click.
  for (let i = 0; i < 3 && (await option.getAttribute('aria-selected')) !== 'true'; i++)
    await search.press('ArrowDown')
  await expect(option).toHaveAttribute('aria-selected', 'true')
  await search.press('Enter')
  const target = page.locator('[data-search-target=true]')
  await expect(target).toBeInViewport()
  await expect(target).toHaveAttribute('id', 'history-4')
  await expect(target).toContainText(query)
  await expect(page.getByRole('button', { name: '跳到最新消息' })).toBeVisible()
  expect(requests.filter((url) => url.includes('/history?locate='))).toHaveLength(1)
  if (process.env.AW_SCREENSHOTS)
    await page.screenshot({ path: process.env.AW_SCREENSHOTS + '/session-search-target.png' })
})
