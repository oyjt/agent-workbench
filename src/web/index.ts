import { serve } from '@hono/node-server'
import { createModel, readConfig } from '../providers/index.ts'
import { createTools } from '../harness/tools.ts'
import { AgentRuntime } from '../runtime/index.ts'
import { createApp } from './app.ts'

try {
  const port = Number(process.env.PORT || 3000)
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('端口不合法')
  const runtime = new AgentRuntime(createModel(readConfig()), createTools())
  serve({ fetch: createApp(runtime, port).fetch, hostname: '127.0.0.1', port }, () => {
    console.log(`Agent Workbench：http://127.0.0.1:${port}`)
  })
} catch {
  console.error('启动失败，请检查 .env 配置')
  process.exitCode = 1
}
