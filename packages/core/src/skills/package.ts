import { createHash } from 'node:crypto'
import { lstat, opendir, realpath, open } from 'node:fs/promises'
import { join } from 'node:path'
import { constants } from 'node:fs'
import { z } from 'zod'
import { parseDocument, visit } from 'yaml'
import {
  skillFileSchema,
  skillSourceSchema,
  type SkillFile,
  type SkillSource,
} from '@agent-workbench/protocol/search'

export const skillBytes = 32_000
export const packageBytes = 128 * 1024
export const packageFiles = 40
export const hashBytes = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')
export const nameSchema = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
const oldNameSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/)
const metadata = z.object({
  name: oldNameSchema,
  description: z.string().trim().min(1).max(1024),
  license: z.string().max(500).optional(),
  compatibility: z.string().max(500).optional(),
  metadata: z.record(z.string().max(128), z.string().max(1024)).optional(),
  'allowed-tools': z.string().max(1024).optional(),
})
export const skillCredential =
  /(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-[a-zA-Z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{12,}|AKIA[A-Z0-9]{16})\b|(?:api[ _-]?key|password|secret|token|密码|密钥)[\s"']*[:=：]\s*["']?[^\s"']{3,}|https?:\/\/[^\s/@:]+:[^\s/@]+@)/i

export function strictText(data: Buffer) {
  if (data.includes(0)) throw Error('拒绝二进制技能文本')
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data)
}

/** YAML 完整语义（含多行），禁别名、自定义标签、重复键和过深结构；声明不构成权限。 */
export function parseSkillText(content: string, existing = false) {
  if (
    !content ||
    Buffer.byteLength(content) > skillBytes ||
    content.includes('\0') ||
    Buffer.from(content, 'utf8').toString('utf8') !== content
  )
    throw Error('技能正文大小或格式无效')
  const front = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1]
  if (!front || Buffer.byteLength(front) > 12_000) throw Error('技能缺少有效元数据')
  try {
    const doc = parseDocument(front, { schema: 'core', strict: true, uniqueKeys: true })
    if (doc.errors.length || doc.warnings.length) throw Error('技能 YAML 格式无效或键重复')
    let count = 0
    visit(doc, (_key, node, path) => {
      if (++count > 500 || path.length > 12) throw Error('技能 YAML 超过结构限制')
      if (node && typeof node === 'object' && 'tag' in node && node.tag)
        throw Error('不允许自定义 YAML 标签')
      if (node && typeof node === 'object' && 'anchor' in node && node.anchor)
        throw Error('不允许 YAML 锚点')
    })
    visit(doc, {
      Alias() {
        throw Error('不允许 YAML 别名')
      },
    })
    const raw = doc.toJS({ maxAliasCount: 0 }) as unknown
    const parsed = metadata.parse(raw)
    if (!existing) nameSchema.parse(parsed.name)
    return { ...parsed, digest: hashBytes(content) }
  } catch (error) {
    // 仅已保存的 v1 单文件记录继续按原先安全的两字段语义读取；新包/新导入一律严格 YAML。
    if (!existing) throw error
    const entries = front.split(/\r?\n/).flatMap((line) => {
      const found = line.match(/^(name|description):\s*(.+)$/)
      return found ? [[found[1], found[2].replace(/^["']|["']$/g, '')]] : []
    })
    if (new Set(entries.map((e) => e[0])).size !== entries.length) throw error
    const legacy = z
      .object({ name: oldNameSchema, description: z.string().trim().min(1).max(240) })
      .safeParse(Object.fromEntries(entries))
    if (!legacy.success) throw error
    return { ...legacy.data, digest: hashBytes(content) }
  }
}

export function validPackagePath(path: string) {
  if (path.length > 240 || path.includes('\\') || path.includes(':') || path.split('/').length > 10)
    return false
  return path
    .split('/')
    .every(
      (part) =>
        !!part &&
        part.length <= 96 &&
        /^[\p{L}\p{N}_ -][\p{L}\p{N}_. -]*$/u.test(part) &&
        !part.endsWith('.') &&
        !part.endsWith(' ') &&
        !/(?:^\.|credential|secret|password|private[-_]?key|api[-_]?key|^_meta\.json$|^__MACOSX$|^Thumbs\.db$)/i.test(
          part
        ) &&
        !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)
    )
}

export type SkillPackage = { files: SkillFile[]; source: SkillSource; digest: string; name: string }
export function fileBytes(file: SkillFile) {
  const data = Buffer.from(file.data, 'base64')
  if (data.toString('base64') !== file.data || data.length > skillBytes)
    throw Error('技能文件编码或大小无效')
  return data
}
export function validatePackageFiles(files: readonly SkillFile[]) {
  const parsed = z.array(skillFileSchema).min(1).max(packageFiles).parse(files)
  const sorted = parsed.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  const seen = new Set<string>()
  let total = 0
  const hashes: { path: string; sha256: string }[] = []
  for (const file of sorted) {
    const key = file.path.normalize('NFC').toLowerCase()
    const data = fileBytes(file)
    if (
      !validPackagePath(file.path) ||
      seen.has(key) ||
      [...seen].some((p) => p.startsWith(key + '/') || key.startsWith(p + '/')) ||
      (total += data.length) > packageBytes
    )
      throw Error('拒绝超限或冲突的技能包路径')
    seen.add(key)
    // 签名或已安装标签不授权上传凭据。二进制仅作惰性资源元数据，禁止读取或执行。
    if (skillCredential.test(data.toString('utf8'))) throw Error('技能包疑似包含敏感凭据')
    hashes.push({ path: file.path, sha256: hashBytes(data) })
  }
  return { sorted, hashes }
}
export function preparePackage(
  files: readonly SkillFile[],
  source: SkillSource,
  expectedName?: string
): SkillPackage {
  const { sorted, hashes } = validatePackageFiles(files)
  const cleanSource = skillSourceSchema.parse(source)
  const main = sorted.find((f) => f.path === 'SKILL.md')
  if (!main) throw Error('技能包缺少 SKILL.md')
  const { name } = parseSkillText(strictText(fileBytes(main)))
  if (expectedName && expectedName !== name) throw Error('技能目录名称不符')
  return {
    name,
    files: sorted,
    source: cleanSource,
    digest: hashBytes(JSON.stringify([cleanSource, hashes])),
  }
}
export function packageContent(pkg: SkillPackage) {
  return strictText(fileBytes(pkg.files.find((f) => f.path === 'SKILL.md')!))
}
export function packageFilesInfo(pkg: SkillPackage) {
  return pkg.files.map((file) => ({
    path: file.path,
    size: fileBytes(file).length,
    sha256: hashBytes(fileBytes(file)),
    readable: /^(references|assets)\//.test(file.path) && isReadable(file),
    executable: false as const,
  }))
}
function isReadable(file: SkillFile) {
  try {
    strictText(fileBytes(file))
    return !file.path.startsWith('scripts/')
  } catch {
    return false
  }
}
export function readPackageResource(pkg: SkillPackage, path: string) {
  if (!/^(references|assets)\//.test(path) || !validPackagePath(path))
    throw Error('仅允许已确认技能包内的 references/assets 资源')
  const file = pkg.files.find((f) => f.path === path)
  if (!file || !isReadable(file)) throw Error('技能资源不可读取，脚本与二进制不执行')
  return strictText(fileBytes(file))
}
/** 仅扫描明确选择的目录；不跟随链接，不解压/执行任何文件，所有资源冻结到内存快照。 */
export async function readSkillDirectory(root: string) {
  if ((await realpath(root)) !== root || !(await lstat(root)).isDirectory())
    throw Error('拒绝技能目录链接')
  const files: SkillFile[] = []
  let total = 0,
    directories = 0
  async function walk(folder: string, prefix: string) {
    if (++directories > packageFiles || (await realpath(folder)) !== folder)
      throw Error('技能目录超过限制或链接')
    for await (const entry of await opendir(folder)) {
      const relative = prefix + entry.name,
        path = join(folder, entry.name)
      if (!validPackagePath(relative)) throw Error('技能包路径无效')
      if (entry.isDirectory()) {
        await walk(path, relative + '/')
        continue
      }
      if (!entry.isFile() || files.length >= packageFiles || (await realpath(path)) !== path)
        throw Error('技能包仅允许普通文件')
      const handle = await open(
        path,
        constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
      )
      try {
        const before = await handle.stat()
        if (
          !before.isFile() ||
          before.nlink !== 1 ||
          before.size > skillBytes ||
          total + before.size > packageBytes
        )
          throw Error('技能文件过大或链接')
        const bytes = Buffer.alloc(before.size + 1)
        const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0)
        const after = await lstat(path)
        if (
          before.ino !== after.ino ||
          before.dev !== after.dev ||
          before.size !== after.size ||
          before.mtimeMs !== after.mtimeMs ||
          before.ctimeMs !== after.ctimeMs ||
          after.nlink !== 1 ||
          bytesRead !== before.size ||
          (await realpath(path)) !== path
        )
          throw Error('技能文件读取时已变化')
        total += bytesRead
        files.push({ path: relative, data: bytes.subarray(0, bytesRead).toString('base64') })
      } finally {
        await handle.close()
      }
    }
  }
  await walk(root, '')
  return files
}
