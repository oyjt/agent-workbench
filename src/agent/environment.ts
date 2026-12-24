import { randomUUID } from 'node:crypto'
import { createBashTool } from '@ai-sdk/tool-bash'
import type { ToolSet } from 'ai'
import { builtinTools } from '../tools/builtin.ts'
import { openVirtualSandbox } from '../sandbox/index.ts'
import { discoverSkills } from '../skills/index.ts'
import { openMcp } from '../mcp/index.ts'
import { readPolicy } from '../policy/index.ts'

export async function openEnvironment(env:NodeJS.ProcessEnv=process.env){
  const tools:ToolSet={...builtinTools}
  const policy=readPolicy(env.AGENT_PERMISSIONS)
  const sandboxMode=env.AGENT_SANDBOX||'off'
  if(!['off','virtual'].includes(sandboxMode))throw Error('仅支持 off 或 virtual 沙箱模式')
  if(env.AGENT_WORKSPACE&&sandboxMode!=='virtual')throw Error('工作区需要 AGENT_SANDBOX=virtual')
  const sandbox=sandboxMode==='virtual'?await openVirtualSandbox(env.AGENT_WORKSPACE):undefined
  let mcp:Awaited<ReturnType<typeof openMcp>>|undefined
  try{
    if(sandbox)tools.bash=createBashTool({workingDirectory:'/work',maxOutputLength:8000,timeout:10_000})
    if(env.AGENT_SKILLS_DIR){
      const skills=await discoverSkills(env.AGENT_SKILLS_DIR)
      if(skills.metadata.length)tools.load_skill=skills.loadSkill
    }
    if(env.AGENT_MCP_CONFIG){mcp=await openMcp(env.AGENT_MCP_CONFIG);Object.assign(tools,mcp.tools)}
    return {tools,policy,sandbox:sandbox?.sandbox,sandboxId:sandbox?randomUUID():undefined,fileCount:sandbox?.fileCount,close:async()=>{await mcp?.close();await sandbox?.close()}}
  }catch(error){await mcp?.close();await sandbox?.close();throw error}
}
