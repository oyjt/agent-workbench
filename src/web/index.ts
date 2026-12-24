import { serve } from '@hono/node-server'
import { createModel, readConfig } from '../providers/index.ts'
import { createHarness } from '../harness/index.ts'
import { AgentRuntime } from '../runtime/index.ts'
import { openRuntimeStorage } from '../storage/runtime.ts'
import { createApp } from './app.ts'

try {
  const port = Number(process.env.PORT || 3000)
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('端口不合法')
  const config = readConfig()
  const model = createModel(config)
  const harness = await createHarness()
  const runtime = new AgentRuntime(model, harness.tools, openRuntimeStorage(config))
  const server = serve({ fetch: createApp(runtime, port).fetch, hostname: '127.0.0.1', port }, () => {
    console.log(`Agent Workbench：http://127.0.0.1:${port}`)
  })
  const close = () => { server.close(async () => { await harness.close(); runtime.close() }) }
  process.once('SIGINT', close)
  process.once('SIGTERM', close)
} catch {
  console.error('启动失败，请检查 .env 配置')
  process.exitCode = 1
}
