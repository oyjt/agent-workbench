import { z } from 'zod'
import { minimatch } from 'minimatch'
import type { ToolSet } from 'ai'
import { isPublicWebRead } from '../tools/public-web-read.ts'

const decisionSchema = z.enum(['allow', 'ask', 'deny'])
const toolNames = z.string().regex(/^(?:\*|[A-Za-z0-9_-]{1,64})$/)
const ruleSchema = z
  .object({
    pattern: z
      .string()
      .min(1)
      .max(200)
      .refine((p) => !p.includes('\\') && !p.startsWith('/') && !p.split('/').includes('..')),
    decision: decisionSchema,
  })
  .strict()
const policySchema = z
  .object({
    tools: z.record(toolNames, decisionSchema).optional(),
    paths: z.array(ruleSchema).max(64).optional(),
    commands: z.array(ruleSchema).max(64).optional(),
  })
  .strict()
export type Policy = z.infer<typeof policySchema>
export type Permission = z.infer<typeof decisionSchema>
const safeTools = new Set([
  'current_time',
  'artifact_list',
  'artifact_read',
  'load_skill',
  'read_skill_resource',
  'read_context',
  'search_memory',
  'search_tools',
  'update_plan',
  'list_files',
  'read_file',
  'search_files',
  'glob_files',
  'git_status',
  'git_diff',
  'git_log',
  'git_branch',
  'git_show',
  'read_project_rules',
  'project_tests',
  'job_status',
])
const fileTools = new Set([
  'list_files',
  'read_file',
  'search_files',
  'glob_files',
  'git_status',
  'git_diff',
  'git_log',
  'git_branch',
  'git_show',
  'read_project_rules',
  'replace_text',
  'create_file',
])
const localTools = new Set([
  ...safeTools,
  ...fileTools,
  'ask_user',
  'delegate',
  'cancel_job',
  'artifact_create',
  'artifact_generate_document',
  'artifact_update',
])
export function readPolicy(value?: string): Policy {
  return value ? policySchema.parse(JSON.parse(value)) : {}
}
export function stricter(...decisions: (Permission | undefined)[]): Permission {
  return decisions.includes('deny') ? 'deny' : decisions.includes('ask') ? 'ask' : 'allow'
}
const glob = (resource: string, pattern: string) =>
  minimatch(resource, pattern, { dot: true, nocase: false, nonegate: true, nocomment: true })
/** 目录规则也覆盖后代。递归搜索只读取允许的路径，不把 ask 规则当作默认允许。 */
export function pathPermission(policy: Policy, path: string): Permission {
  const parts = path.split('/'),
    prefixes = parts.map((_, i) => parts.slice(0, i + 1).join('/'))
  return stricter(
    ...(policy.paths ?? [])
      .filter((rule) =>
        prefixes.some(
          (p) =>
            glob(p, rule.pattern) ||
            (rule.pattern.endsWith('/**') && p === rule.pattern.slice(0, -3))
        )
      )
      .map((rule) => rule.decision)
  )
}
export function commandPermission(policy: Policy, name: string): Permission {
  if (policy.paths?.some((rule) => rule.decision !== 'allow')) return 'deny'
  return stricter(
    ...(policy.commands ?? [])
      .filter((rule) => glob(name, rule.pattern))
      .map((rule) => rule.decision)
  )
}
export function permission(
  name: string,
  tools: ToolSet,
  policy: Policy,
  input?: unknown
): Permission {
  if (!Object.hasOwn(tools, name)) return 'deny'
  const definition = tools[name]
  return registeredPermission(
    name,
    policy,
    input,
    definition.type === 'provider' && definition.isProviderExecuted === true,
    isPublicWebRead(name, definition)
  )
}
/** 注册目录中的工具策略说明；执行入口仍须先检查工具实际存在。 */
export function registeredPermission(
  name: string,
  policy: Policy,
  input?: unknown,
  providerExecuted = false,
  trustedWebRead = false
): Permission {
  const values = [
    safeTools.has(name) ||
    (name === 'web_search' && providerExecuted) ||
    (['web_fetch', 'web_search'].includes(name) && trustedWebRead)
      ? 'allow'
      : 'ask',
    policy.tools?.['*'],
    policy.tools?.[name],
  ] as (Permission | undefined)[]
  // 通用宿主/MCP/扩展可绕过文件工具的细粒度限制；有路径限制时不给它们执行权限。
  if (policy.paths?.some((rule) => rule.decision !== 'allow') && !localTools.has(name))
    values.push('deny')
  const params = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
  if (fileTools.has(name)) {
    const path = params.path ?? params.directory
    if (typeof path === 'string') values.push(pathPermission(policy, path))
  }
  if (name === 'project_command' || name === 'start_job') {
    if (name === 'start_job') values.push(policy.tools?.project_command)
    if (typeof params.name === 'string') values.push(commandPermission(policy, params.name))
  }
  return stricter(...values)
}
export function toolApproval(name: string, tools: ToolSet, policy: Policy, input?: unknown) {
  const value = permission(name, tools, policy, input)
  return value === 'deny'
    ? ('denied' as const)
    : value === 'ask'
      ? ('user-approval' as const)
      : ('not-applicable' as const)
}
