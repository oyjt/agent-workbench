import { serve } from '@hono/node-server'
import { createTaskService } from './tasks.ts'
import { mountWeb } from './web.ts'
const port=Number(process.env.AGENT_PORT||'3210')
if(!Number.isInteger(port)||port<1024||port>65535)throw Error('AGENT_PORT 无效')
const service=await createTaskService(port)
const web=await mountWeb(service.app)
const server=serve({fetch:service.app.fetch,hostname:'127.0.0.1',port},async()=>{
  await service.run()
  console.log('Agent Workbench http://127.0.0.1:'+port)
})
async function shutdown(){
  server.close()
  await web.close()
  await service.close()
  process.exit(0)
}
process.once('SIGINT',()=>void shutdown())
process.once('SIGTERM',()=>void shutdown())
