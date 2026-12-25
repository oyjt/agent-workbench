import { serve } from '@hono/node-server'
import { resumeHook } from 'workflow/api'
import { createTaskService } from '@agent-workbench/server/tasks'
const port=Number(process.env.AGENT_PORT),service=await createTaskService(port)
// 故障测试专用：独立控制 app 决定提交与官方 hook 投递，不将故障开关放入产品 API。
service.app.post('/test/deliver',async c=>{
  const a=service.tasks.decided()[0]
  if(!a)return c.json({error:'missing'},404)
  await resumeHook(a.token,a.decision!)
  process.kill(process.pid,'SIGKILL')
  return c.json({ok:true})
})
serve({fetch:service.app.fetch,hostname:'127.0.0.1',port},async()=>{
  if(process.env.NO_DISPATCH==='1')await service.world.start?.()
  else await service.run()
  console.log('READY')
})
