import { expect,it } from 'vitest'
import { fileURLToPath } from 'node:url'
import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { createMCPClient } from '@ai-sdk/mcp'
import { StdioMCPTransport } from '@ai-sdk/mcp/mcp-stdio'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { z } from 'zod'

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
