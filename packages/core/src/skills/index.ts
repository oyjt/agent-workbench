import { readdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { tool } from 'ai'
import { z } from 'zod'
import { readBoundedText } from '../tools/safe-files.ts'

const nameSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/)
const metadata = z.object({ name: nameSchema, description: z.string().trim().min(1).max(240) })

// 审计发现 Harness helper + just-bash 的中文编码损坏；此处只做必要的 UTF-8 元数据适配。
export async function discoverSkills(directory: string) {
  const root = await realpath(directory)
  const skills: { name: string; description: string; path: string }[] = []
  for (const entry of (await readdir(root, { withFileTypes: true }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .slice(0, 100)) {
    if (!entry.isDirectory() || !nameSchema.safeParse(entry.name).success) continue
    const path = join(root, entry.name, 'SKILL.md')
    try {
      const content = await readBoundedText(root, path, 32_000)
      const front = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1]
      if (!front) continue
      const values = Object.fromEntries(
        front.split(/\r?\n/).flatMap((line) => {
          const match = line.match(/^(name|description):\s*(.+)$/)
          return match ? [[match[1], match[2].replace(/^["']|["']$/g, '')]] : []
        })
      )
      const result = metadata.safeParse(values)
      if (result.success && result.data.name === entry.name) skills.push({ ...result.data, path })
    } catch {
      /* 忽略无效或越界技能 */
    }
  }
  return {
    metadata: skills.map(({ name, description }) => ({ name, description })),
    loadSkill: tool({
      description:
        '按需读取显式配置的技能正文。可用技能：' +
        skills.map((s) => s.name + '：' + s.description).join('；'),
      inputSchema: z.object({ name: nameSchema }).strict(),
      execute: async ({ name }) => {
        const skill = skills.find((s) => s.name === name)
        if (!skill) throw Error('技能未注册')
        return await readBoundedText(root, skill.path, 32_000)
      },
    }),
  }
}
