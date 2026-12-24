import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import type { Context } from 'hono'
import type { AgentRuntime, RunEvent, RunOptions } from '../runtime/index.ts'
import { ApprovalBroker } from '../harness/approval.ts'
import { modeSchema } from '../runtime/planner.ts'
import { page } from './page.ts'

const inputSchema = z.object({ input: z.string().trim().min(1).max(32_000), mode: modeSchema.optional(), workflowId: z.string().max(32).optional() }).strict()

// 只接受本地同源请求；不向浏览器传递任何模型凭据。
export function createApp(runtime: AgentRuntime, port: number) {
  const app = new Hono()
  const approvals = new ApprovalBroker()
  const origin = `http://127.0.0.1:${port}`
  app.use('*', async (c, next) => {
    if (c.req.header('host') !== `127.0.0.1:${port}`) return c.text('禁止访问', 403)
    if (c.req.method !== 'GET' && c.req.header('origin') !== origin) return c.text('禁止跨域访问', 403)
    await next()
    c.header('X-Content-Type-Options', 'nosniff')
    c.header('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'")
    c.header('Cache-Control', 'no-store')
  })
  app.get('/', c => c.html(page.html))
  app.get('/app.js', c => c.body(page.js, 200, { 'Content-Type': 'text/javascript; charset=utf-8' }))
  app.get('/app.css', c => c.body(page.css, 200, { 'Content-Type': 'text/css; charset=utf-8' }))
  app.post('/api/approval', bodyLimit({ maxSize: 4096 }), async c => {
    const decision = z.object({ id: z.uuid(), allow: z.boolean() }).safeParse(await c.req.json().catch(() => null))
    if (!decision.success) return c.text('审批请求无效', 400)
    return approvals.respond(decision.data.id, decision.data.allow) ? c.json({ ok: true }) : c.text('审批已失效', 409)
  })
  app.get('/api/state', c => c.json({ session: runtime.session, ...runtime.state, messages: runtime.transcript, workflows: runtime.workflows.map(w=>({id:w.id,title:w.title})) }))
  app.post('/api/abandon', c => {
    try { runtime.abandon(); return c.json({ ok: true }) }
    catch { return c.text('任务正在运行', 409) }
  })
  app.post('/api/resume', c => streamRun(c, (emit, options) => runtime.resume(emit, options)))
  app.post('/api/chat', bodyLimit({ maxSize: 200_000 }), async c => {
    if (!c.req.header('content-type')?.startsWith('application/json')) return c.text('请求必须为 JSON', 415)
    if (Number(c.req.header('content-length') ?? 0) > 200_000) return c.text('请求过大', 413)
    const input = inputSchema.safeParse(await c.req.json().catch(() => null))
    if (!input.success) return c.text('输入不合法', 400)
    if (input.data.mode === 'workflow' && !runtime.workflows.some(w => w.id === input.data.workflowId)) return c.text('必须选择已注册工作流', 400)
    return streamRun(c, (emit, options) => runtime.run(input.data.input, emit, { ...options, mode: input.data.mode, workflowId: input.data.workflowId }))
  })
  function streamRun(c: Context, run: (emit: (event: RunEvent) => void, options: RunOptions) => Promise<void>) {
    const abort = new AbortController()
    c.req.raw.signal.addEventListener('abort', () => abort.abort(), { once: true })
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const encoder = new TextEncoder()
        try {
          await run(event => {
            if (!abort.signal.aborted) controller.enqueue(encoder.encode(JSON.stringify(event) + '\n'))
          }, { signal: abort.signal, approve: approvals.request(request => {
            if (!abort.signal.aborted) controller.enqueue(encoder.encode(JSON.stringify({ type: 'approval', request }) + '\n'))
          }) })
        } catch {
          if (!abort.signal.aborted) controller.enqueue(encoder.encode(JSON.stringify({ type: 'error', message: '任务正在运行，或需要先恢复/放弃未完成任务' }) + '\n'))
        } finally {
          if (!abort.signal.aborted) controller.close()
        }
      },
      cancel() { abort.abort() },
    })
    return new Response(stream, { headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8' } })
  }
  return app
}
