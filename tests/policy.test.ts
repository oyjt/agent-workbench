import { it, expect } from 'vitest'
import { mkdtemp, mkdir, rm, writeFile, access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { tool } from 'ai'
import { z } from 'zod'
import { Workspace } from '@agent-workbench/core/workspace/index'
import {
  pathPermission,
  permission,
  readPolicy,
  toolApproval,
} from '@agent-workbench/core/policy/index'

it('路径拒绝优先，递归搜索不泄漏受限文件，外部工具不能绕过路径边界', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aw-policy-'))
  try {
    await mkdir(join(root, 'private'))
    await writeFile(join(root, 'private', 'hidden.txt'), 'marker-PRIVATE')
    await writeFile(join(root, 'protected.txt'), 'marker-ASK')
    await writeFile(join(root, 'public.txt'), 'marker-PUBLIC')
    const policy = readPolicy(
      JSON.stringify({
        tools: { '*': 'allow' },
        paths: [
          { pattern: 'private/**', decision: 'deny' },
          { pattern: 'private/hidden.txt', decision: 'allow' },
          { pattern: 'protected.txt', decision: 'ask' },
        ],
      })
    )
    const workspace = await Workspace.open(root, 'edit', {}, policy)
    const tools = workspace.tools()
    expect(pathPermission(policy, 'private/hidden.txt')).toBe('deny')
    expect(toolApproval('read_file', tools, policy, { path: 'protected.txt' })).toBe(
      'user-approval'
    )
    expect(toolApproval('read_file', tools, policy, { path: 'private/hidden.txt' })).toBe('denied')
    expect((await workspace.list()).entries.map((e) => e.path)).toEqual(['public.txt'])
    expect((await workspace.search('marker')).hits.map((e) => e.path)).toEqual(['public.txt'])
    await expect(workspace.read('private/hidden.txt')).rejects.toThrow('权限')
    expect(
      permission('mcp_untrusted', { mcp_untrusted: tool({ inputSchema: z.object({}) }) }, policy)
    ).toBe('deny')
    expect(
      permission(
        'project_command',
        { project_command: tool({ inputSchema: z.object({}) }) },
        policy,
        { name: 'test' }
      )
    ).toBe('deny')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
it('隔离模式必须实际通过 Bubblewrap 自检，失败时不回退宿主', async () => {
  const root = await mkdtemp(join(tmpdir(), 'aw-isolated-')),
    outside = await mkdtemp(join(tmpdir(), 'aw-outside-'))
  try {
    await writeFile(join(root, 'inside.txt'), 'inside')
    await writeFile(join(outside, 'outside.txt'), 'outside')
    let workspace: Workspace
    try {
      workspace = await Workspace.open(
        root,
        'edit',
        {
          inside: ['/usr/bin/cat', '/workspace/inside.txt'],
          outside: ['/usr/bin/cat', join(outside, 'outside.txt')],
          marker: ['/usr/bin/touch', join(root, 'unexpected-marker')],
        },
        {},
        'bubblewrap'
      )
    } catch (error) {
      expect(String(error)).toContain('隔离自检失败')
      await expect(access(join(root, 'unexpected-marker'))).rejects.toThrow()
      console.info('当前平台或环境不支持 Bubblewrap，自检失败且未启动宿主命令')
      return
    }
    expect((await workspace.command('inside')).stdout).toContain('inside')
    expect((await workspace.command('outside')).exitCode).not.toBe(0)
    expect((await workspace.command('outside')).stdout).not.toContain('outside')
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  }
}, 20_000)
