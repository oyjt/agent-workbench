import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { mountWeb } from './web.ts'
const port=Number(process.env.AGENT_PORT||'3210')
if(!Number.isInteger(port)||port<1024||port>65535)throw Error('AGENT_PORT 无效')
const app=new Hono()
app.use('*',async(c,next)=>{
 const host=c.req.header('host'),origin=c.req.header('origin')
 if(!['127.0.0.1:'+port,'localhost:'+port].includes(host??'')||(origin&&origin!=='http://'+host))return c.text('禁止跨源请求',403)
 if(!['GET','HEAD'].includes(c.req.method)&&!c.req.header('content-type')?.startsWith('application/json'))return c.text('需要 JSON 请求',415)
 await next()
})
app.get('/health',c=>c.json({ok:true}))
app.onError((_e,c)=>c.json({error:'请求失败或状态不允许该操作'},400))
const web=await mountWeb(app)
const server=serve({fetch:app.fetch,hostname:'127.0.0.1',port},()=>console.log('Agent Workbench http://127.0.0.1:'+port))
let stopping=false
async function shutdown(){if(stopping)return;stopping=true;server.close();await web.close();process.exit(0)}
process.once('SIGINT',()=>void shutdown())
process.once('SIGTERM',()=>void shutdown())
