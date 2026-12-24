import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { loadWorkflows } from '../runtime/workflow.ts'
import { readContextBudget } from '../runtime/context.ts'
import { RunStore } from './store.ts'
import type { ProviderConfig } from '../providers/index.ts'

export function openRuntimeStorage(config: ProviderConfig, env: NodeJS.ProcessEnv = process.env) {
  // 会话按模型和工作环境隔离，不保存凭据。权限变更在恢复时使用当前配置。
  const scope = createHash('sha256').update(JSON.stringify([
    config.provider, config.model, config.baseURL ?? '',
    env.AGENT_WORKSPACE ? resolve(env.AGENT_WORKSPACE) : '',
    env.AGENT_SKILLS_DIR ? resolve(env.AGENT_SKILLS_DIR) : '',
    env.AGENT_MCP_CONFIG ? resolve(env.AGENT_MCP_CONFIG) : '',
  ])).digest('hex')
  return {
    store: new RunStore(env.AGENT_DB || '.workbench/workbench.sqlite'),
    session: env.AGENT_SESSION || 'default',
    scope,
    contextBudget: readContextBudget(env.AGENT_CONTEXT_CHARS),
    workflows: loadWorkflows(env.AGENT_WORKFLOW_CONFIG),
  }
}
