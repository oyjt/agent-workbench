import { createTools, readPermissions } from './tools.ts'
import { addWorkspaceTools, Workspace } from './workspace.ts'
import { addSkillTools } from './skills.ts'
import { connectMcp } from './mcp.ts'

export async function createHarness(env: NodeJS.ProcessEnv = process.env) {
  const tools = createTools(readPermissions(env.AGENT_PERMISSIONS))
  if (env.AGENT_WORKSPACE) addWorkspaceTools(tools, await Workspace.open(env.AGENT_WORKSPACE))
  if (env.AGENT_SKILLS_DIR) await addSkillTools(tools, env.AGENT_SKILLS_DIR)
  const close = env.AGENT_MCP_CONFIG ? await connectMcp(tools, env.AGENT_MCP_CONFIG) : async () => {}
  return { tools, close }
}
