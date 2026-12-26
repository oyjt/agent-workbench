import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { readFile } from 'node:fs/promises'
import { fingerprintTools, type ToolSet } from 'ai'
import type { Config } from '../config/index.ts'

export async function sessionScope(
  config: Config,
  tools: ToolSet,
  env: NodeJS.ProcessEnv = process.env,
  harnessScope?: string
) {
  const mcpHash = env.AGENT_MCP_CONFIG
    ? createHash('sha256')
        .update(await readFile(env.AGENT_MCP_CONFIG))
        .digest('hex')
    : ''
  const fingerprints = await fingerprintTools(tools)
  // 仅持久化配置指纹；模型或 MCP 密钥不进入应用数据库。
  return createHash('sha256')
    .update(
      JSON.stringify([
        config.provider,
        config.model,
        config.baseURL ?? '',
        ...(config.reasoning ? [config.reasoning] : []),
        env.AGENT_PERMISSIONS ?? '',
        env.AGENT_WORKSPACE_SCOPE ?? 'default',
        env.AGENT_WORKSPACE ? resolve(env.AGENT_WORKSPACE) : '',
        env.AGENT_SKILLS_DIR ? resolve(env.AGENT_SKILLS_DIR) : '',
        env.AGENT_MCP_CONFIG ? resolve(env.AGENT_MCP_CONFIG) : '',
        mcpHash,
        Object.entries(fingerprints).sort(),
        ...(env.AGENT_PROFILE_SCOPE ? [env.AGENT_PROFILE_SCOPE] : []),
        ...(env.AGENT_WORKSPACE_MODE && env.AGENT_WORKSPACE_MODE !== 'off'
          ? [
              env.AGENT_WORKSPACE_MODE,
              env.AGENT_TRUST_WORKSPACE_COMMANDS ?? '',
              env.AGENT_COMMAND_ISOLATION ?? 'bubblewrap',
              env.AGENT_WORKSPACE_COMMANDS
                ? createHash('sha256').update(env.AGENT_WORKSPACE_COMMANDS).digest('hex')
                : '',
            ]
          : []),
        ...(harnessScope ? [harnessScope] : []),
      ])
    )
    .digest('hex')
}
