import { tool, type ToolSet, type Tool } from 'ai'
import { z } from 'zod'

export type Permission = 'allow' | 'ask' | 'deny'
const permissionSchema = z.record(z.string(), z.enum(['allow', 'ask', 'deny']))
export function readPermissions(value = process.env.AGENT_PERMISSIONS): Record<string, Permission> {
  return value ? permissionSchema.parse(JSON.parse(value)) : {}
}

export interface ApprovalRequest {
  id: string
  tool: string
  input: unknown
}
export type Approve = (request: ApprovalRequest, signal: AbortSignal) => Promise<boolean>

interface RegisteredTool {
  description: string
  inputSchema: Tool["inputSchema"]
  parse: (input: unknown) => { success: true; data: unknown } | { success: false }
  permission: Permission
  execute: (input: unknown, signal: AbortSignal) => Promise<unknown>
}

export class ToolRegistry {
  #tools = new Map<string, RegisteredTool>()
  #policy: Record<string, Permission>
  constructor(policy: Record<string, Permission> = {}) { this.#policy = { ...policy } }

  register<T>(name: string, definition: {
    description: string
    schema: z.ZodType<T>
    permission: Permission
    execute: (input: T, signal: AbortSignal) => unknown | Promise<unknown>
  }) {
    if (!/^[a-z][a-z0-9_]{0,63}$/.test(name) || this.#tools.has(name)) throw new Error('工具名称无效或重复')
    this.#tools.set(name, { ...definition, inputSchema: definition.schema, parse: input => definition.schema.safeParse(input), execute: async (input, signal) => definition.execute(definition.schema.parse(input), signal) })
  }

  registerExternal(name: string, definition: Omit<RegisteredTool, 'permission'>) {
    if (!/^[a-z][a-z0-9_]{0,63}$/.test(name) || this.#tools.has(name)) throw new Error('工具名称无效或重复')
    this.#tools.set(name, { ...definition, permission: 'ask' })
  }

  // 配置只能收紧工具的固有安全要求，无法绕过强制审批。
  permission(name: string): Permission {
    const baseline = this.#tools.get(name)?.permission ?? 'deny'
    const values = [baseline, this.#policy['*'], this.#policy[name]]
    return values.includes('deny') ? 'deny' : values.includes('ask') ? 'ask' : 'allow'
  }

  definitions(): ToolSet {
    return Object.fromEntries([...this.#tools.entries()]
      .filter(([name]) => this.permission(name) !== 'deny')
      .map(([name, value]) => [name, tool({ description: value.description, inputSchema: value.inputSchema })]))
  }

  async execute(request: ApprovalRequest, approve: Approve | undefined, signal: AbortSignal, beforeExecute?: () => void): Promise<{ ok: boolean; text: string; uncertain?: boolean }> {
    const definition = this.#tools.get(request.tool)
    const permission = this.permission(request.tool)
    if (!definition || permission === 'deny') return { ok: false, text: '工具不存在或已禁止' }
    const parsed = definition.parse(request.input)
    if (!parsed.success) return { ok: false, text: '工具参数不合法' }
    signal.throwIfAborted()
    if (permission === 'ask' && (!approve || !await approve({ ...request, input: parsed.data }, signal))) return { ok: false, text: '用户未批准执行' }
    signal.throwIfAborted()
    beforeExecute?.()
    try {
      const value = await definition.execute(parsed.data, signal)
      signal.throwIfAborted()
      const text = typeof value === 'string' ? value : JSON.stringify(value) ?? '执行完成'
      return { ok: true, text: text.length <= 16000 ? text : text.slice(0, 16000) + '…（已截断）' }
    } catch {
      signal.throwIfAborted()
      return { ok: false, text: '工具执行失败，结果可能不确定，请人工核实', uncertain: true }
    }
  }
}

export function createTools(policy = readPermissions()) {
  const registry = new ToolRegistry(policy)
  registry.register('current_time', {
    description: '获取当前 UTC 时间',
    schema: z.object({}).strict(), permission: 'allow',
    execute: () => new Date().toISOString(),
  })
  registry.register('sum', {
    description: '计算一组数字的和',
    schema: z.object({ numbers: z.array(z.number().finite()).min(1).max(100) }).strict(), permission: 'allow',
    execute: ({ numbers }) => {
      const total = numbers.reduce((a, b) => a + b, 0)
      if (!Number.isFinite(total)) throw Error('数字溢出')
      return total
    },
  })
  return registry
}
