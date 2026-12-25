import type { Hono } from 'hono'
import { serveStatic } from '@hono/node-server/serve-static'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { mountChat } from './chat.ts'

const webRoot = new URL('../../web/', import.meta.url)
const contentSecurityPolicy = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "connect-src 'self'",
  "img-src 'self' blob: data:",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
].join('; ')

export async function mountWeb(app: Hono) {
  const chat = await mountChat(app)
  app.get('/', async (c) =>
    c.html(await readFile(new URL('index.html', webRoot), 'utf8'), 200, {
      'cache-control': 'no-store',
      'content-security-policy': contentSecurityPolicy,
    })
  )
  // 仅服务构建产物；不允许访问源码、项目文件或任意宿主路径。
  app.get(
    '/assets/*',
    async (c, next) => {
      if (
        !/^\/assets\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+\.(?:js|css|woff2?|ttf)$/.test(c.req.path)
      )
        return c.notFound()
      c.header('cache-control', 'no-store')
      await next()
    },
    serveStatic({
      root: fileURLToPath(new URL('dist/', webRoot)),
      rewriteRequestPath: (path) => path.replace(/^\/assets\//, '/'),
    })
  )
  return chat
}
