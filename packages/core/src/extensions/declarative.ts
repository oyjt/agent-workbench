import { z } from 'zod'
import {
  pluginSourceSchema,
  type PluginSource,
  type PluginSummary,
  type SkillFile,
} from '@agent-workbench/protocol/search'
import {
  fileBytes,
  hashBytes,
  preparePackage,
  strictText,
  validatePackageFiles,
  validPackagePath,
  type SkillPackage,
} from '../skills/package.ts'

const id = z
  .string()
  .max(24)
  .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/)
const skillName = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
const permission = z.enum(['skills:read', 'mcp:request', 'run:audit'])
const version = z
  .string()
  .max(40)
  .regex(/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/)
const manifestSchema = z
  .object({
    id,
    version,
    description: z.string().trim().min(1).max(512),
    compatibility: z.literal('1'),
    permissions: z.array(permission).max(3),
    skills: z
      .array(
        z
          .string()
          .max(96)
          .refine(
            (path) => validPackagePath(path) && /^skills\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(path)
          )
      )
      .max(8)
      .default([]),
    mcp: z
      .array(z.string().regex(/^[a-z][a-z0-9_-]{0,19}$/))
      .max(8)
      .default([]),
    commands: z
      .array(
        z
          .object({ name: id, description: z.string().trim().min(1).max(256), skill: skillName })
          .strict()
      )
      .max(12)
      .default([]),
    hooks: z
      .array(z.object({ event: z.literal('run:end'), action: z.literal('audit') }).strict())
      .max(1)
      .default([]),
  })
  .strict()

export type PluginManifest = z.infer<typeof manifestSchema>
export type DeclarativePlugin = {
  manifest: PluginManifest
  files: SkillFile[]
  source: PluginSource
  digest: string
  skills: SkillPackage[]
}
export const pluginCommandId = (plugin: string, command: string) =>
  'plugin-' + plugin + '-' + command

/** 数据包只有 manifest、相对技能目录和许可/说明。无导入模块、命令行、网络钩子或任意执行字段。 */
export function preparePlugin(
  files: readonly SkillFile[],
  candidate: PluginSource
): DeclarativePlugin {
  const source = pluginSourceSchema.parse(candidate)
  const { sorted, hashes } = validatePackageFiles(files)
  const main = sorted.find((file) => file.path === 'plugin.json')
  if (!main) throw Error('插件包缺少 plugin.json')
  const manifest = manifestSchema.parse(JSON.parse(strictText(fileBytes(main))))
  const unique = (values: readonly string[]) => new Set(values).size === values.length
  if (
    ![
      manifest.skills,
      manifest.mcp,
      manifest.permissions,
      manifest.commands.map((c) => c.name),
    ].every(unique)
  )
    throw Error('插件贡献重复')
  const expected = [
    ...(manifest.skills.length ? ['skills:read'] : []),
    ...(manifest.mcp.length ? ['mcp:request'] : []),
    ...(manifest.hooks.length ? ['run:audit'] : []),
  ]
  if (
    manifest.permissions.length !== expected.length ||
    expected.some((p) => !manifest.permissions.includes(p as z.infer<typeof permission>))
  )
    throw Error('权限声明必须与实际贡献一致；不构成授权')
  const skills = manifest.skills.map((path) =>
    preparePackage(
      sorted
        .filter((file) => file.path.startsWith(path + '/'))
        .map((file) => ({ ...file, path: file.path.slice(path.length + 1) })),
      source.kind === 'github'
        ? { ...source, path: [source.path, path].filter(Boolean).join('/') }
        : source,
      path.split('/').at(-1)
    )
  )
  if (manifest.commands.some((command) => !skills.some((skill) => skill.name === command.skill)))
    throw Error('命令仅可引用本插件内的技能')
  if (
    sorted.some(
      (file) =>
        !['plugin.json', 'README.md', 'LICENSE', 'LICENSE.md', 'LICENSE.txt'].includes(file.path) &&
        !manifest.skills.some((path) => file.path.startsWith(path + '/'))
    )
  )
    throw Error('插件包含未声明的文件')
  return {
    manifest,
    files: sorted,
    source,
    digest: hashBytes(JSON.stringify([source, hashes])),
    skills,
  }
}

export function pluginSummary(plugin: DeclarativePlugin, mcp: PluginSummary['mcp']): PluginSummary {
  const { manifest } = plugin
  return {
    version: manifest.version,
    compatibility: manifest.compatibility,
    permissions: manifest.permissions,
    skills: plugin.skills.map((s) => s.name),
    commands: manifest.commands.map((c) => ({
      id: pluginCommandId(manifest.id, c.name),
      description: c.description,
      skill: c.skill,
    })),
    mcp,
    audit: !!manifest.hooks.length,
    source: plugin.source,
  }
}
