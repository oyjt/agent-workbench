import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { randomUUID } from 'node:crypto'
import { ZodError } from 'zod'
import { mountWeb } from './web.ts'
const port = Number(process.env.AGENT_PORT || '3210')
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('AGENT_PORT 无效')
declare module 'hono' {
  interface ContextVariableMap {
    requestId: string
  }
}
const app = new Hono()
app.use('*', async (c, next) => {
  const requestId = randomUUID()
  c.set('requestId', requestId)
  c.header('x-request-id', requestId)
  c.header('x-content-type-options', 'nosniff')
  if (c.req.path.startsWith('/api/')) c.header('cache-control', 'no-store')
  const host = c.req.header('host'),
    origin = c.req.header('origin')
  // OAuth 回调仅允许精确 GET 路径跨站导航；state 单次绑定阻止 CSRF，其余跨源规则完全保留。
  const oauthCallback = c.req.method === 'GET' && c.req.path === '/api/tools/mcp/oauth/callback'
  if (
    !['127.0.0.1:' + port, 'localhost:' + port].includes(host ?? '') ||
    (origin && origin !== 'http://' + host) ||
    (!oauthCallback && c.req.header('sec-fetch-site') === 'cross-site')
  )
    return c.text('禁止跨源请求', 403)
  if (
    !['GET', 'HEAD'].includes(c.req.method) &&
    !/^application\/json(?:\s*;|$)/i.test(c.req.header('content-type') ?? '')
  )
    return c.text('需要 JSON 请求', 415)
  await next()
  if (c.res.status >= 400)
    console.warn(
      JSON.stringify({
        event: 'http.rejected',
        requestId,
        status: c.res.status,
        method: c.req.method,
      })
    )
})
app.use('/api/*', (c, next) => {
  const chat = /^\/api\/sessions\/[A-Za-z0-9_-]+\/chat$/.test(c.req.path)
  return bodyLimit({
    maxSize: chat ? 5 * 1024 * 1024 : 128 * 1024,
    onError: (ctx) =>
      ctx.json(
        { error: chat ? '消息与附件超过 5 MiB' : '请求体超过 128 KiB', code: 'PAYLOAD_LIMIT' },
        413
      ),
  })(c, next)
})
app.get('/health', (c) => c.json({ ok: true }))
// 不记录原始错误、URL、消息、审批参数或凭据。
app.onError((error, c) => {
  const code =
    error instanceof ZodError || error instanceof SyntaxError ? 'INVALID_INPUT' : 'INVALID_STATE'
  return c.json({ error: '请求失败或状态不允许该操作', code, requestId: c.get('requestId') }, 400)
})
const web = await mountWeb(app)
const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port }, () =>
  console.log('Agent Workbench http://127.0.0.1:' + port)
)
let stopping = false
async function shutdown() {
  if (stopping) return
  stopping = true
  server.close()
  await web.close()
  process.exit(0)
}
process.once('SIGINT', () => void shutdown())
process.once('SIGTERM', () => void shutdown())
