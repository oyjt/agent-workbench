import type { Hono } from 'hono'
import { readFile } from 'node:fs/promises'
import { mountChat } from './chat.ts'
const root=new URL('../../web/',import.meta.url)
export async function mountWeb(app:Hono){
  const chat=await mountChat(app)
  app.get('/',async c=>c.html(await readFile(new URL('index.html',root),'utf8'),200,{'cache-control':'no-store','content-security-policy':"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",'x-content-type-options':'nosniff'}))
  app.get('/assets/app.js',async c=>c.body(await readFile(new URL('dist/app.js',root),'utf8'),200,{'content-type':'text/javascript; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'}))
  app.get('/assets/style.css',async c=>c.body(await readFile(new URL('dist/style.css',root),'utf8'),200,{'content-type':'text/css; charset=utf-8','cache-control':'no-store'}))
  return chat
}
