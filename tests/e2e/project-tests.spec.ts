import { chooseOption } from '../fixtures/select-field.ts'
import { test, expect } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { freshBrowserSession } from '../fixtures/browser-session.ts'

test('项目测试经现有审批真实执行，结构化结果随 Run 刷新保留', async ({ page }) => {
  const root = await mkdtemp(join(tmpdir(), 'aw-browser-project-test-'))
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' })
  let original: unknown
  const save = (value: unknown) =>
    page.evaluate(async (body) => {
      const response = await fetch('/api/settings/workspaces', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      return response.status
    }, value)
  try {
    await writeFile(
      join(root, 'package.json'),
      JSON.stringify({
        name: 'workbench-test-fixture',
        private: true,
        scripts: { test: 'node --test --test-reporter=tap fixture.test.mjs' },
      })
    )
    await writeFile(
      join(root, 'fixture.test.mjs'),
      "import test from 'node:test'; import assert from 'node:assert/strict'; test('fixture passes',()=>assert.equal(2+2,4));\n"
    )
    git('init', '-q')
    git('add', '.')
    git(
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      'commit',
      '-qm',
      'test fixture'
    )
    await page.goto('/')
    await freshBrowserSession(page)
    const settings = await page.request.get('/api/settings').then((response) => response.json())
    original = settings.workspaces
    expect(
      await save({
        ...settings.workspaces,
        workspaces: [
          ...settings.workspaces.workspaces,
          {
            id: 'test-fixture',
            label: '项目测试夹具',
            root,
            mode: 'edit',
            isolation: 'trusted',
            trustCommands: true,
            commands: { test: ['npm', 'test'] },
          },
        ],
      })
    ).toBe(200)
    await page.reload()
    await freshBrowserSession(page)
    await page.getByLabel('新会话配置').click()
    await chooseOption(page.getByRole('combobox', { name: '新会话工作区' }), {
      label: '项目测试夹具 · 编辑',
    })
    await page.getByRole('textbox', { name: '输入消息' }).fill('执行真实项目测试')
    await page.getByRole('button', { name: '发送消息' }).click()
    const approval = page.getByRole('region', { name: '工具审批：project_command' })
    await expect(approval).toBeVisible()
    await approval.getByRole('button', { name: '批准' }).click()
    await expect(page.locator('#send')).toHaveAccessibleName('发送消息', { timeout: 30000 })
    await page.getByRole('button', { name: '运行详情', exact: true }).click()
    const results = page.getByRole('region', { name: '项目测试' })
    await expect(results).toContainText('退出码通过')
    await expect(results).toContainText('退出码 0')
    await expect(results).toContainText('输出报告：通过 1 / 失败 0 / 总计 1')
    await results.getByText('test', { exact: true }).click()
    await expect(results).toContainText('fixture passes')
    if (process.env.AW_SCREENSHOTS) {
      mkdirSync(process.env.AW_SCREENSHOTS, { recursive: true })
      await page.screenshot({ path: process.env.AW_SCREENSHOTS + '/v11-d-project-tests.png' })
    }
    await page.reload()
    await page.getByRole('button', { name: '运行详情', exact: true }).click()
    await expect(results).toContainText('退出码通过')
  } finally {
    try {
      if (original) {
        expect(await save(original)).toBe(200)
        await page.reload()
        await page.locator('#new-chat').click()
        await expect(page.locator('#send')).toHaveAccessibleName('发送消息')
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
})
