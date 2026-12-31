import { readdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { tool } from 'ai'
import { z } from 'zod'
import { readBoundedText } from '../tools/safe-files.ts'

const nameSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/)
const metadata = z.object({ name: nameSchema, description: z.string().trim().min(1).max(240) })
const digest = (content: string) => createHash('sha256').update(content).digest('hex')

/** 仅解析原有 SKILL.md 元数据格式，不执行正文、脚本或资源。 */
export function parseSkillText(content: string) {
  if (
    !content ||
    Buffer.byteLength(content) > 32_000 ||
    content.includes('\0') ||
    Buffer.from(content, 'utf8').toString('utf8') !== content
  )
    throw Error('技能正文大小或格式无效')
  const front = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1]
  if (!front) throw Error('技能缺少元数据')
  const entries = front.split(/\r?\n/).flatMap((line) => {
    const match = line.match(/^(name|description):\s*(.+)$/)
    return match ? [[match[1], match[2].replace(/^["']|["']$/g, '')]] : []
  })
  if (new Set(entries.map(([key]) => key)).size !== entries.length) throw Error('技能元数据重复')
  return { ...metadata.parse(Object.fromEntries(entries)), digest: digest(content) }
}
type Skill = ReturnType<typeof parseSkillText> & { load: () => Promise<string> }
function skillRegistry(
  skills: Skill[],
  invalid: { name: string; valid: false }[] = [],
  source = 'managed'
) {
  const load = async (name: string) => {
    const skill = skills.find((s) => s.name === name)
    if (!skill) throw Error('技能未注册')
    const content = await skill.load()
    if (digest(content) !== skill.digest) throw Error('技能正文已变化，请重启服务重新确认')
    return content
  }
  return {
    validation: [
      ...skills.map(({ name, description }) => ({ name, description, valid: true as const })),
      ...invalid,
    ],
    preview: load,
    metadata: skills.map(({ name, description }) => ({ name, description })),
    fingerprints: skills.map(({ name, digest }) => ({ name, digest, source })),
    loadSkill: tool({
      description:
        '按需读取显式配置的技能正文。可用技能：' +
        skills.map((s) => s.name + '：' + s.description).join('；'),
      inputSchema: z.object({ name: nameSchema }).strict(),
      execute: async ({ name }) => load(name),
    }),
  }
}

// 可信外部目录只读；正文实际摘要绑定启动发现，读时复核。
export async function discoverSkills(directory: string) {
  const root = await realpath(directory)
  const skills: Skill[] = []
  const invalid: { name: string; valid: false }[] = []
  for (const entry of (await readdir(root, { withFileTypes: true }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .slice(0, 100)) {
    if (!entry.isDirectory() || !nameSchema.safeParse(entry.name).success) continue
    const path = join(root, entry.name, 'SKILL.md')
    try {
      const load = () => readBoundedText(root, path, 32_000)
      const parsed = parseSkillText(await load())
      if (parsed.name !== entry.name) throw Error('技能目录名称不符')
      skills.push({ ...parsed, load })
    } catch {
      invalid.push({ name: entry.name, valid: false })
    }
  }
  return skillRegistry(skills, invalid, digest(root))
}

/** 受管 SKILL.md 是已确认的不可变纯文本快照，不访问同目录其它文件。 */
export function managedSkills(contents: readonly string[]) {
  return skillRegistry(
    contents.map((content) => ({ ...parseSkillText(content), load: async () => content }))
  )
}
