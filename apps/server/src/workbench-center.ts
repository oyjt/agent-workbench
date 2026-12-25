import type { Hono } from 'hono'
import { z } from 'zod'
import type { AppStore } from '@agent-workbench/core/storage/index'
import { deleteMemory, listMemory, saveMemory } from '@agent-workbench/core/storage/memory'
import { listTasks } from '@agent-workbench/core/storage/task-center'

/** 记忆修改只接受本地用户的显式请求；既有 Host/Origin/JSON 中间件继续生效。 */
export function mountWorkbenchCenter(
  app: Hono,
  store: AppStore,
  checkWritable: (session: string) => unknown
) {
  app.get('/api/tasks', (c) => c.json(listTasks(store)))
  app.get('/api/sessions/:id/memory', (c) =>
    c.json(listMemory(store, c.req.param('id'), c.req.query('q')))
  )
  app.post('/api/sessions/:id/memory', async (c) => {
    checkWritable(c.req.param('id'))
    const { text } = z
      .object({ text: z.string().trim().min(1).max(1000) })
      .strict()
      .parse(await c.req.json())
    return c.json(saveMemory(store, c.req.param('id'), text), 201)
  })
  app.post('/api/sessions/:id/memory/:memory/delete', async (c) => {
    z.object({})
      .strict()
      .parse(await c.req.json())
    return c.json({ deleted: deleteMemory(store, c.req.param('id'), c.req.param('memory')) })
  })
}
