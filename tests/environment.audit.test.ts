import { expect,it } from 'vitest'
import { mkdtemp,writeFile,readFile,mkdir,rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { createJustBashNetworkSandboxSession,resumeJustBashNetworkSandboxSession } from '@ai-sdk/sandbox-just-bash'
import { readWorkDirSkillsV2 } from '@ai-sdk/harness/utils'
import { HarnessAgent } from '@ai-sdk/harness/agent'
import { createAiSdk } from '@ai-sdk/harness-ai-sdk'
import { createWorld } from '@workflow/world-local'
import { ToolLoopAgent } from 'ai'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { createMCPClient } from '@ai-sdk/mcp'
import { StdioMCPTransport } from '@ai-sdk/mcp/mcp-stdio'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { z } from 'zod'

it('官方 just-bash Sandbox：宿主项目只读 overlay、虚拟写入、外部测试文件不可读且无法按 ID 恢复',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'aw-sandbox-audit-'))
  const root=join(dir,'project');await mkdir(root);await writeFile(join(root,'sample.txt'),'original');await writeFile(join(dir,'outside.txt'),'OUTSIDE_SENTINEL')
  const sandbox=await createJustBashNetworkSandboxSession({overlayRoot:root,cwd:'/home/user/project',timeoutMs:5000})
  try{
    const env=sandbox.restricted()
    expect((await env.run({command:'cat sample.txt'})).stdout.trim()).toBe('original')
    await env.run({command:'echo modified > sample.txt'})
    expect((await env.run({command:'cat sample.txt'})).stdout.trim()).toBe('modified')
    expect(await readFile(join(root,'sample.txt'),'utf8')).toBe('original')
    const result=await env.run({command:'cat '+join(dir,'outside.txt')})
    expect(result.exitCode).not.toBe(0);expect(result.stdout).not.toContain('OUTSIDE_SENTINEL')
    await expect(resumeJustBashNetworkSandboxSession({sandboxId:sandbox.id})).rejects.toThrow('cannot be resumed')
  }finally{await sandbox.destroy();await rm(dir,{recursive:true,force:true})}
})
it('官方 Skills 发现可运行，但 just-bash 组合的中文正文损坏；原生 readTextFile 完整',async()=>{
  const sandbox=await createJustBashNetworkSandboxSession({cwd:'/work'})
  try{
    const env=sandbox.restricted()
    await env.run({command:'mkdir -p skills/demo'})
    await env.writeTextFile({path:'/work/skills/demo/SKILL.md',content:'---\nname: demo\ndescription: 仅在测试时加载\n---\n技能正文。'})
    const result=await readWorkDirSkillsV2({sandboxSession:env,directoryPaths:['skills']})
    expect(JSON.stringify(result)).not.toContain('技能正文')
    expect(await env.readTextFile({path:'/work/skills/demo/SKILL.md'})).toContain('技能正文')
    expect(JSON.stringify(result)).toContain('demo')
  }finally{await sandbox.destroy()}
})
it('Harness V2 实际直连自定义 Provider 被拒绝（不能冒充 Gateway）',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'aw-harness-audit-'))
  const world=createWorld({dataDir:dir,recoverActiveRuns:false})
  const sandbox=await createJustBashNetworkSandboxSession({cwd:'/work'})
  try{
    const direct=new ToolLoopAgent({model:createOpenAICompatible({name:'audit',baseURL:'http://127.0.0.1:1/v1',apiKey:'dummy'})('mock')})
    const agent=new HarnessAgent({id:'audit-direct',harness:createAiSdk({agent:direct}),world,getSandboxSession:async()=>sandbox,auth:{mode:'direct',env:{OPENAI_API_KEY:'dummy'},provider:'openai'}})
    let error=''
    try{
      const session=await agent.createSession({sandboxSession:sandbox})
      const result=await agent.generate({session,prompt:'仅测试直连'})
      error=JSON.stringify(result)
    }catch(e){error=String(e)}
    expect(error).toMatch(/direct.*not supported|only supports 'ai-gateway'/i)
  }finally{await sandbox.destroy();await world.close?.();await rm(dir,{recursive:true,force:true})}
},20000)
it('官方 MCP client 使用 stdio 与 Streamable HTTP 发现和调用实际 echo server',async()=>{
  const stdio=await createMCPClient({transport:new StdioMCPTransport({command:process.execPath,args:[fileURLToPath(new URL('./fixtures/echo-mcp.ts',import.meta.url))]})})
  try{
    const tools=await stdio.tools()
    expect(Object.keys(tools)).toContain('echo')
    const res=await tools.echo.execute?.({text:'stdio'},{toolCallId:'x',messages:[],context:{}})
    expect(JSON.stringify(res)).toContain('stdio')
  }finally{await stdio.close()}
  const server=createServer(async(req,res)=>{
    if(req.method!=='POST'){res.writeHead(405);res.end();return}
    const mcp=new McpServer({name:'echo-http',version:'1.0.0'})
    mcp.registerTool('echo',{description:'回显',inputSchema:{text:z.string()}},async({text})=>({content:[{type:'text',text}]}))
    const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined})
    await mcp.connect(transport)
    res.on('close',()=>{void mcp.close()})
    await transport.handleRequest(req,res)
  }).listen(0,'127.0.0.1')
  await once(server,'listening')
  const port=(server.address() as AddressInfo).port
  try{
    const client=await createMCPClient({transport:{type:'http',url:`http://127.0.0.1:${port}/mcp`}})
    try{
      const tools=await client.tools()
      expect(Object.keys(tools)).toContain('echo')
      expect(JSON.stringify(await tools.echo.execute?.({text:'http'},{toolCallId:'y',messages:[],context:{}}))).toContain('http')
    }finally{await client.close()}
  }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()))}
},20000)

it('官方 createBashTool 经 AI SDK 审批策略和受限 Sandbox 执行真实虚拟命令',async()=>{
  const {createBashTool}=await import('@ai-sdk/tool-bash')
  const {generateText,isStepCount}=await import('ai')
  const {MockLanguageModelV4}=await import('ai/test')
  const sandbox=await createJustBashNetworkSandboxSession({cwd:'/work'})
  const usage={inputTokens:{total:3,noCache:3,cacheRead:undefined,cacheWrite:undefined},outputTokens:{total:2,text:2,reasoning:undefined}}
  try{
    const env=sandbox.restricted()
    const model=new MockLanguageModelV4({doGenerate:[{content:[{type:'tool-call',toolCallId:'bash-1',toolName:'bash',input:'{"command":"echo ok > audit.txt"}'}],finishReason:{unified:'tool-calls',raw:'tool_calls'},usage,warnings:[]},{content:[{type:'text',text:'ok'}],finishReason:{unified:'stop',raw:'stop'},usage,warnings:[]}]})
    const result=await generateText({model,prompt:'创建虚拟文件',tools:{bash:createBashTool({timeout:5000,maxOutputLength:4000})},experimental_sandbox:env,toolApproval:{bash:'approved'},stopWhen:isStepCount(2)})
    expect(result.text).toBe('ok')
    expect((await env.readTextFile({path:'/work/audit.txt'}))?.trim()).toBe('ok')
  }finally{await sandbox.destroy()}
})
