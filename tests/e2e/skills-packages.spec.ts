import { test, expect } from '@playwright/test'
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { freshBrowserSession } from '../fixtures/browser-session.ts'
import type { InstallationState } from '@agent-workbench/protocol/search'

test('真实目录导入、预览确认、待重启启停、失败更新不覆盖、显式技能引用', async ({ page }) => {
  const parent = mkdtempSync(join(tmpdir(), 'aw-browser-pkg-')),
    root = join(parent, 'web-pkg')
  mkdirSync(join(root, 'references'), { recursive: true })
  mkdirSync(join(root, 'scripts'))
  writeFileSync(
    join(root, 'SKILL.md'),
    '---\nname: web-pkg\ndescription: >-\n  浏览器技能\n  包验证\n---\n测试源文本 <script>noExecution()</script>'
  )
  writeFileSync(join(root, 'references/r.md'), '不能自动执行第三方内容')
  writeFileSync(join(root, 'scripts/do.sh'), '#!/bin/sh\necho NEVER')
  const endpoint = '/api/tools/installations'
  async function state(): Promise<InstallationState> {
    const r = await page.request.get(endpoint)
    expect(r.ok()).toBe(true)
    return r.json()
  }
  try {
    await page.goto('/')
    await freshBrowserSession(page)
    await page.getByRole('button', { name: '输入工具菜单' }).click()
    await page.getByRole('menuitem', { name: '扩展管理' }).click()
    await page.getByRole('tab', { name: 'Skills', exact: true }).click()
    const managed = page.getByRole('region', { name: '受管安装' })
    await expect(managed.getByRole('button', { name: '导入技能目录' })).toBeEnabled()
    await page.getByRole('button', { name: '发现', exact: true }).click()
    const source = managed.getByRole('combobox', { name: '技能目录来源' })
    await expect(source).toContainText('skills.sh')
    await source.click()
    await page.getByRole('option', { name: '腾讯 SkillHub' }).click()
    await expect(source).toContainText('腾讯 SkillHub')
    await page.locator("input[aria-label='选择技能包目录']").setInputFiles(root)
    const confirm = page.getByRole('dialog', { name: '确认安装受管工具' })
    await expect(confirm).toContainText('浏览器技能 包验证')
    await expect(confirm).toContainText('noExecution()')
    await confirm.locator('summary').click()
    await expect(confirm).toContainText('scripts/do.sh')
    await expect(confirm).toContainText('不可执行/仅快照')
    expect((await state()).skills.find((s) => s.name === 'web-pkg')).toBeUndefined()
    if (process.env.AW_SCREENSHOTS)
      await page.screenshot({ path: join(process.env.AW_SCREENSHOTS, 'extension-b-preview.png') })
    await confirm.getByRole('button', { name: '确认安装' }).click()
    await expect(confirm).toHaveCount(0)
    const installed = await state()
    expect(installed.skills.find((s) => s.name === 'web-pkg')).toMatchObject({
      active: false,
      installed: true,
    })
    await managed.getByRole('button', { name: '禁用 web-pkg' }).click()
    await page
      .getByRole('dialog', { name: '确认禁用受管工具' })
      .getByRole('button', { name: '确认禁用' })
      .click()
    await expect(managed.getByText('已禁用', { exact: true })).toBeVisible()
    const disabled = await state()
    expect(disabled.skills.find((s) => s.name === 'web-pkg')?.enabled).toBe(false)
    // ZIP/path/metadata invalid package preview cannot alter installed snapshot.
    writeFileSync(join(root, 'SKILL.md'), 'broken')
    await page.locator("input[aria-label='选择技能包目录']").setInputFiles(root)
    await expect(managed.getByRole('alert')).toContainText('预览失败')
    expect((await state()).revision).toBe(disabled.revision)
    await managed.getByRole('button', { name: '启用 web-pkg' }).click()
    await page
      .getByRole('dialog', { name: '确认启用受管工具' })
      .getByRole('button', { name: '确认启用' })
      .click()
    await expect(managed.getByRole('button', { name: '禁用 web-pkg' })).toBeVisible()
    await managed.getByRole('button', { name: '卸载 web-pkg' }).click()
    await page
      .getByRole('dialog', { name: '确认卸载受管工具' })
      .getByRole('button', { name: '确认卸载' })
      .click()
    await expect(managed.getByText('web-pkg', { exact: true })).toHaveCount(0)
    // 浏览器启动时已经实际配置的技能；不把待重启条目当成可用。
    await expect(
      page.getByRole('button', { name: '引用 browser-skill', exact: true })
    ).toBeVisible()
    await page.getByRole('button', { name: '引用 browser-skill', exact: true }).click()
    await expect(page.getByRole('dialog', { name: '扩展管理' })).toHaveCount(0)
    await expect(page.locator('#composer')).toContainText('技能 ·')
    if (process.env.AW_SCREENSHOTS)
      await page.screenshot({
        path: join(process.env.AW_SCREENSHOTS, 'extension-b-composer-reference.png'),
      })
    const received = page.waitForResponse(
      (res) => res.url().endsWith('/chat') && res.request().method() === 'POST'
    )
    const sent = page.waitForRequest(
      (req) => req.url().endsWith('/chat') && req.method() === 'POST'
    )
    await page.locator('#composer textarea').fill('技能引用验证')
    await page.locator('#composer textarea').press('Enter')
    const body = (await sent).postDataJSON()
    expect(body.skillReferences).toEqual([
      { name: 'browser-skill', digest: expect.stringMatching(/^[a-f0-9]{64}$/) },
    ])
    expect((await received).ok()).toBe(true)
    await expect(page.getByText(/技能引用快照/)).toBeVisible()
    await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
  } finally {
    rmSync(parent, { recursive: true, force: true })
  }
})
