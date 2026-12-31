import { asSchema, type ToolSet } from 'ai'
import type { ToolInfo, ToolSource } from '@agent-workbench/protocol/search'
import { permission, registeredPermission, type Policy } from '../policy/index.ts'

/** 仅合并 SDK 定义；检查整批名称后再写入，绝不覆盖已有工具。 */
export function addTools(target: ToolSet, incoming: ToolSet) {
  for (const name of Object.keys(incoming))
    if (Object.hasOwn(target, name)) throw Error('工具名称冲突：' + name)
  Object.assign(target, incoming)
}

export function combineTools(...sets: ToolSet[]): ToolSet {
  const result: ToolSet = Object.create(null)
  for (const set of sets) addTools(result, set)
  return result
}

/** 运行时绑定的定义不在启动目录中伪造 execute 或 schema。 */
export const runToolDescriptions = {
  ask_user: '暂停并等待用户回答',
  update_plan: '更新当前 Run 任务计划',
  read_context: '读取本会话归档内容',
  search_memory: '查询同配置的用户显式记忆',
  artifact_list: '列出当前会话产物',
  artifact_read: '读取产物',
  artifact_create: '经审批创建文本产物',
  artifact_generate_document: '经审批生成并验证 PDF/DOCX/XLSX 文件',
  artifact_update: '经审批更新产物版本',
  start_job: '启动已配置后台命令',
  job_status: '读取后台任务状态',
  cancel_job: '取消后台任务',
  delegate: '经审批委派独立只读子任务',
} as const
type RunTool = keyof typeof runToolDescriptions

/** 格式与 Agent 模式/续接/子任务相同的运行条件。目录仅投影普通 Agent Run 的候选。 */
export function runToolNames(options: {
  jobs: boolean
  delegate: boolean
  child?: boolean
  plain?: boolean
  continuing?: boolean
}): RunTool[] {
  if (options.plain || options.continuing) return []
  const names: RunTool[] = ['read_context', 'update_plan']
  if (options.child) return names
  names.push(
    'ask_user',
    'search_memory',
    'artifact_list',
    'artifact_read',
    'artifact_create',
    'artifact_generate_document',
    'artifact_update'
  )
  if (options.jobs) names.push('start_job', 'job_status', 'cancel_job')
  if (options.delegate) names.push('delegate')
  return names
}

export function runToolInfo(name: RunTool, policy: Policy, enabled: boolean): ToolInfo {
  const decision = enabled ? registeredPermission(name, policy) : 'deny'
  return {
    name,
    description: runToolDescriptions[name],
    sourceKind: 'runtime',
    sourceId: 'run',
    availability: enabled ? 'run-bound' : 'disabled',
    enabled: enabled && decision !== 'deny',
    permission: decision,
    deferred: false,
  }
}

export function toolInfo(
  name: string,
  definition: ToolSet[string],
  policy: Policy,
  source: ToolSource,
  schema?: string,
  enabled = true
): ToolInfo {
  const provider = source.sourceKind === 'provider'
  const decision = enabled ? permission(name, { [name]: definition }, policy) : 'deny'
  const effective = provider && decision !== 'allow' ? 'deny' : decision
  return {
    name,
    description:
      typeof definition.description === 'string'
        ? definition.description
        : provider
          ? '模型供应商原生搜索（仅策略允许时注册）'
          : '动态工具说明',
    ...source,
    availability: !enabled
      ? 'disabled'
      : provider
        ? 'provider-native'
        : name === 'search_tools'
          ? 'run-bound'
          : definition.execute
            ? 'registered'
            : 'probe-only',
    enabled: enabled && effective !== 'deny',
    permission: effective,
    deferred: enabled && !!definition.deferLoading,
    ...(schema ? { schema } : {}),
  }
}

/** 仅投影结构，不输出 schema 默认值、示例、任意 URL 或扩展属性。 */
function schemaStructure(value: unknown, depth = 0, budget = { nodes: 256 }): unknown {
  if (--budget.nodes < 0) return undefined
  if (typeof value === 'boolean') return value
  if (!value || typeof value !== 'object' || Array.isArray(value) || depth > 8) return undefined
  const source = value as Record<string, unknown>,
    result: Record<string, unknown> = Object.create(null)
  const types = ['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']
  if (typeof source.type === 'string' && types.includes(source.type)) result.type = source.type
  if (Array.isArray(source.type))
    result.type = source.type.filter((x) => typeof x === 'string' && types.includes(x))
  if (Array.isArray(source.required))
    result.required = source.required
      .filter((x) => typeof x === 'string' && x.length <= 128)
      .slice(0, 64)
  if (
    source.properties &&
    typeof source.properties === 'object' &&
    !Array.isArray(source.properties)
  )
    result.properties = Object.fromEntries(
      Object.entries(source.properties)
        .filter(([k]) => k.length <= 128)
        .slice(0, 64)
        .map(([k, v]) => [k, schemaStructure(v, depth + 1, budget)])
    )
  for (const key of ['items', 'additionalProperties', 'not'] as const) {
    const child = schemaStructure(source[key], depth + 1, budget)
    if (child !== undefined) result[key] = child
  }
  for (const key of ['allOf', 'anyOf', 'oneOf'] as const)
    if (Array.isArray(source[key]))
      result[key] = source[key].slice(0, 16).map((item) => schemaStructure(item, depth + 1, budget))
  for (const key of [
    'minLength',
    'maxLength',
    'minimum',
    'maximum',
    'minItems',
    'maxItems',
  ] as const)
    if (typeof source[key] === 'number' && Number.isFinite(source[key])) result[key] = source[key]
  return result
}

export async function toolSchemaSummary(definition: ToolSet[string]) {
  const schema = JSON.stringify(
    schemaStructure(await asSchema(definition.inputSchema).jsonSchema),
    null,
    2
  )
  return schema && schema.length <= 12_000 ? schema : undefined
}
