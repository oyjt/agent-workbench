import {loadExtensions} from '../extensions/index.ts'
import {resolvePreset,presetPolicy} from '../presets/index.ts'
import {stableHash} from './prompt.ts'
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
  const preset=resolvePreset(env.AGENT_PRESET)
  const extensions=await loadExtensions(env)
  const policy=presetPolicy(preset,readPolicy(env.AGENT_PERMISSIONS))
  const sandboxMode=env.AGENT_SANDBOX||'off'
  if(!['off','virtual'].includes(sandboxMode))throw Error('仅支持 off 或 virtual 沙箱模式')
  if(env.AGENT_WORKSPACE&&sandboxMode!=='virtual')throw Error('工作区需要 AGENT_SANDBOX=virtual')
  const sandbox=sandboxMode==='virtual'&&preset.tools!=='no-external'?await openVirtualSandbox(env.AGENT_WORKSPACE):undefined
  let mcp:Awaited<ReturnType<typeof openMcp>>|undefined
  try{
    if(sandbox)tools.bash=createBashTool({workingDirectory:'/work',maxOutputLength:8000,timeout:10_000})
    const dirs=[...(env.AGENT_SKILLS_DIR?[env.AGENT_SKILLS_DIR]:[]),...extensions.skillDirectories]
    if(dirs.length){
      const discovered=await Promise.all(dirs.map(discoverSkills))
      const skills=discovered.flatMap(s=>s.metadata)
      if(new Set(skills.map(s=>s.name)).size!==skills.length)throw Error('技能名称冲突')
      // 单个目录直接复用；多目录用 SDK tool 与同一安全 loader 组合。
      if(discovered.length===1){if(skills.length)tools.load_skill=discovered[0].loadSkill}
      else if(skills.length){
        const {tool}=await import('ai'),{z}=await import('zod')
        tools.load_skill=tool({description:'按需加载技能：'+skills.map(s=>s.name+'：'+s.description).sort().join('；'),inputSchema:z.object({name:z.string()}).strict(),execute:async(input,options)=>{
          const source=discovered.find(s=>s.metadata.some(m=>m.name===input.name))
          if(!source?.loadSkill.execute)throw Error('技能未注册')
          return await source.loadSkill.execute(input,options)
        }})
      }
    }
    if(env.AGENT_MCP_CONFIG&&preset.tools!=='no-external'){mcp=await openMcp(env.AGENT_MCP_CONFIG);Object.assign(tools,mcp.tools)}
    for(const [name,definition] of Object.entries(extensions.tools)){if(Object.hasOwn(tools,name))throw Error('工具名称冲突');tools[name]=definition}
    if(preset.tools==='no-external')for(const name of Object.keys(tools))if(!['sum','current_time','load_skill'].includes(name))delete tools[name]
    const sections=[...(preset.section?[preset.section]:[]),...extensions.prompts]
    const harness={preset,extensions,sections,scope:preset.id==='general'&&!extensions.fingerprints.length?'':stableHash([preset.id,extensions.fingerprints,sections]),env}
    return {tools,policy,harness,sandbox:sandbox?.sandbox,sandboxId:sandbox?randomUUID():undefined,fileCount:sandbox?.fileCount,close:async()=>{try{await extensions.emit('close',{})}finally{await mcp?.close();await sandbox?.close()}}}
  }catch(error){await mcp?.close();await sandbox?.close();throw error}
}
