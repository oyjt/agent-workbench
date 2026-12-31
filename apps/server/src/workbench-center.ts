import type { Hono } from 'hono'
import { z } from 'zod'
import type { AppStore } from '@agent-workbench/core/storage/index'
import {
  deleteMemory,
  suggestMemory,
  confirmMemorySuggestion,
  editMemory,
  listMemory,
  saveMemory,
} from '@agent-workbench/core/storage/memory'
import { sessionActivity } from '@agent-workbench/core/storage/session-activity'

/** 记忆修改只接受本地用户的显式请求；既有 Host/Origin/JSON 中间件继续生效。 */
export function mountWorkbenchCenter(
  app: Hono,
  store: AppStore,
  checkWritable: (session: string) => unknown
) {
  app.get('/api/sessions/activity', (c) => {
    const ids = z
      .array(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/))
      .max(200)
      .parse(c.req.query('ids') ? c.req.query('ids')!.split(',') : [])
    return c.json(sessionActivity(store, [...new Set(ids)]))
  })
  app.get('/api/sessions/:id/memory', (c) =>
    c.json(listMemory(store, c.req.param('id'), c.req.query('q')))
  )
  app.get('/api/sessions/:id/memory/suggestions', (c) => {
    const id = c.req.param('id')
    checkWritable(id)
    return c.json(suggestMemory(store, id))
  })
  app.post('/api/sessions/:id/memory/suggestions/confirm', async (c) => {
    const id = c.req.param('id')
    const body = z
      .object({
        messageIndex: z.int().min(0),
        sourceHash: z.string().regex(/^[a-f0-9]{64}$/),
        text: z.string().trim().min(1).max(1000),
        confirmed: z.literal(true),
      })
      .strict()
      .parse(await c.req.json())
    checkWritable(id)
    return c.json(confirmMemorySuggestion(store, id, body), 201)
  })
  app.post('/api/sessions/:id/memory', async (c) => {
    const { text } = z
      .object({ text: z.string().trim().min(1).max(1000), confirmed: z.literal(true) })
      .strict()
      .parse(await c.req.json())
    checkWritable(c.req.param('id'))
    return c.json(saveMemory(store, c.req.param('id'), text), 201)
  })
  app.post('/api/sessions/:id/memory/:memory/edit', async (c) => {
    const body = z
      .object({
        text: z.string().trim().min(1).max(1000),
        expectedVersion: z.int().min(1),
        confirmed: z.literal(true),
      })
      .strict()
      .parse(await c.req.json())
    checkWritable(c.req.param('id'))
    return c.json(
      editMemory(store, c.req.param('id'), c.req.param('memory'), body.text, body.expectedVersion)
    )
  })
  app.post('/api/sessions/:id/memory/:memory/delete', async (c) => {
    z.object({})
      .strict()
      .parse(await c.req.json())
    return c.json({ deleted: deleteMemory(store, c.req.param('id'), c.req.param('memory')) })
  })
}
