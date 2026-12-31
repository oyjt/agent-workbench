import { toolSearch, type ToolSet } from 'ai'
import { z } from 'zod'
import { permission, type Policy } from '../policy/index.ts'
import { orderedTools } from './prompt.ts'
export function discoveryTools(
  tools: ToolSet,
  policy: Policy,
  env: NodeJS.ProcessEnv = process.env
) {
  const threshold = env.AGENT_DEFER_THRESHOLD
    ? z.coerce.number().int().min(1).max(512).parse(env.AGENT_DEFER_THRESHOLD)
    : 8
  const enabled = env.AGENT_DEFER_TOOLS !== 'off'
  const mcpCount = Object.keys(tools).filter(
    (n) => n.startsWith('mcp_') && permission(n, tools, policy) !== 'deny'
  ).length
  const result: ToolSet = {}
  for (const [name, definition] of Object.entries(tools)) {
    const defer =
      enabled && (definition.deferLoading || (name.startsWith('mcp_') && mcpCount >= threshold))
    result[name] = { ...definition, deferLoading: !!defer }
  }
  const eligible = Object.entries(result).filter(
    ([n, t]) => t.deferLoading && permission(n, result, policy) !== 'deny'
  )
  if (eligible.length) {
    if (Object.hasOwn(result, 'search_tools')) throw Error('工具名称冲突：search_tools')
    result.search_tools = toolSearch({ maxResults: 5 })
  }
  const active = Object.keys(result)
    .filter((n) => permission(n, result, policy) !== 'deny')
    .sort()
  return { tools: orderedTools(result), active }
}
