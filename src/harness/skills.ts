import { z } from 'zod'
import { Workspace } from './workspace.ts'
import type { ToolRegistry } from './tools.ts'

const nameSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/)
export async function addSkillTools(registry: ToolRegistry, directory: string) {
  const workspace = await Workspace.open(directory)
  const entries = await workspace.list('.')
  const names: string[] = []
  for (const entry of entries) {
    if (entry.type !== 'directory' || !nameSchema.safeParse(entry.name).success) continue
    try { await workspace.path(entry.name + '/SKILL.md'); names.push(entry.name) } catch { /* 忽略无效目录 */ }
  }
  if (!names.length) return
  registry.register('load_skill', {
    description: '按需读取用户配置的技能说明。可用技能：' + names.join(', '),
    schema: z.object({ name: nameSchema }).strict(), permission: 'allow',
    execute: ({ name }) => {
      if (!names.includes(name)) throw Error('技能未注册')
      return workspace.read(name + '/SKILL.md')
    },
  })
}
