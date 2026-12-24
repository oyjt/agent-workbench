import { Hono } from 'hono'
import { serve } from '@hono/node-server'
import { createWorld } from '@workflow/world-local'
import { setWorld } from 'workflow/runtime'
import { start, getRun, resumeHook } from 'workflow/api'
import { POST, HEAD } from '../../.well-known/workflow/v1/flow.mjs'
const port=Number(process.env.PORT)
const world=createWorld({dataDir:process.env.AUDIT_WORLD,baseUrl:`http://127.0.0.1:${port}`})
setWorld(world)
const app=new Hono()
app.post('/.well-known/workflow/v1/flow',c=>POST(c.req.raw))
if(HEAD)app.on('HEAD','/.well-known/workflow/v1/flow',c=>HEAD(c.req.raw))
app.get('/health',c=>c.text('ok'))
app.post('/start',async c=>{
  const {path,token,kind}=await c.req.json()
  const name=kind==='interrupt'?'auditInterrupted':kind==='retry'?'auditRetry':kind==='agent'?'auditWorkflowAgent':'auditRecovery'
  const run=await start({workflowId:'workflow//./workflows/audit//'+name},name==='auditRecovery'?[path,token]:[path],{world})
  return c.json({id:run.runId})
})
app.post('/resume',async c=>{const {token,text}=await c.req.json();await resumeHook(token,text);return c.json({ok:true})})
app.get('/status/:id',async c=>{const run=getRun(c.req.param('id'));return c.json({status:await run.status})})
app.get('/result/:id',async c=>c.json({result:await getRun(c.req.param('id')).returnValue}))
app.get('/cancel/:id',async c=>{await getRun(c.req.param('id')).cancel();return c.json({ok:true})})
serve({fetch:app.fetch,hostname:'127.0.0.1',port},async()=>{await world.start?.();console.log('READY')})
