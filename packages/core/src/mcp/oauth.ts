import {
  auth,
  type OAuthClientProvider,
  type OAuthAuthorizationServerInformation,
  type OAuthTokens,
} from '@ai-sdk/mcp'
import { createHash, randomBytes } from 'node:crypto'
import { lstat, mkdir, realpath, unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import { dataDirectory, writeCatalog } from '../config/catalog-file.ts'
import { readBoundedText } from '../tools/safe-files.ts'
import { pinnedMcpFetch } from './network.ts'
import type { McpDefinition } from './index.ts'

type OAuthServer = Extract<McpDefinition, { transport: 'http' }> & {
  oauth: NonNullable<Extract<McpDefinition, { transport: 'http' }>['oauth']>
}
const key = (server: OAuthServer) =>
  createHash('sha256').update(JSON.stringify(server)).digest('hex')
const tokenSchema = z
  .object({
    key: z.string().regex(/^[a-f0-9]{64}$/),
    accessToken: z
      .string()
      .min(1)
      .max(16000)
      .regex(/^[A-Za-z0-9._~+\/=-]+$/),
    expiresAt: z.number().int().positive().optional(),
  })
  .strict()
const loopback = (u: URL) =>
  u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)
export function isOAuthServer(server: McpDefinition): server is OAuthServer {
  return server.transport === 'http' && !!server.oauth
}
async function tokenLocation(env: NodeJS.ProcessEnv, server: OAuthServer, create = false) {
  const dir = resolve(dataDirectory(env))
  if (create) await mkdir(dir, { recursive: true, mode: 0o700 })
  const root = await realpath(dir)
  if (!(await lstat(root)).isDirectory()) throw Error('OAuth 数据目录无效')
  return { root, path: join(root, 'mcp-oauth-' + key(server) + '.json') }
}
/** 仅在真实执行连接时读取服务端专用文件。Token 只绑定完整配置，不进入 Run/UI。 */
export async function readMcpOAuthToken(server: OAuthServer, env: NodeJS.ProcessEnv) {
  try {
    const { root, path } = await tokenLocation(env, server)
    const info = await lstat(path)
    if (process.platform !== 'win32' && info.mode & 0o077) throw Error('OAuth 凭据文件权限不安全')
    const token = tokenSchema.parse(JSON.parse(await readBoundedText(root, path, 32_000)))
    if (token.key !== key(server) || (token.expiresAt && token.expiresAt <= Date.now())) return
    return {
      token: token.accessToken,
      fingerprint: createHash('sha256').update(token.accessToken).digest('hex'),
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw Error('MCP OAuth 凭据不可用')
  }
}
type Pending = {
  server: OAuthServer
  provider: OAuthClientProvider
  expires: number
  signal: AbortSignal
  abort: AbortController
}
export class McpOAuth {
  private pending = new Map<string, Pending>()
  private active = new Set<AbortController>()
  private closed = false
  private readonly env: NodeJS.ProcessEnv
  constructor(env: NodeJS.ProcessEnv = process.env) {
    this.env = { ...env }
  }
  private transport(server: OAuthServer, signal: AbortSignal) {
    const serverUrl = new URL(server.url),
      issuer = new URL(server.oauth.issuer)
    return async (input: string | URL | Request, init?: RequestInit) => {
      if (input instanceof Request) throw Error('OAuth 请求类型不支持')
      const url = new URL(String(input))
      if (
        url.username ||
        url.password ||
        url.hash ||
        ![serverUrl.origin, issuer.origin].includes(url.origin)
      )
        throw Error('OAuth 请求目标未授权')
      // 授权交换只可发往明确配置的 issuer，绝不跟随跨域端点或重定向。
      if (init?.method === 'POST' && url.origin !== issuer.origin)
        throw Error('OAuth Token 端点不匹配')
      const deadline = AbortSignal.any([
        signal,
        AbortSignal.timeout(8000),
        ...(init?.signal ? [init.signal] : []),
      ])
      if (loopback(url)) {
        // 本机管理员明确配置的同源 loopback 测试/内部授权；公网不降级到 HTTP。
        if (!loopback(serverUrl) || !loopback(issuer)) throw Error('拒绝公网 OAuth 跳转本机')
        const response = await fetch(url, { ...init, redirect: 'error', signal: deadline })
        const reader = response.body?.getReader()
        const chunks: Uint8Array[] = []
        let size = 0
        if (reader)
          try {
            for (;;) {
              const next = await reader.read()
              if (next.done) break
              size += next.value.length
              if (size > 256 * 1024) throw Error('OAuth 响应超限')
              chunks.push(next.value)
            }
          } finally {
            await reader.cancel().catch(() => {})
            reader.releaseLock()
          }
        const bytes = Buffer.concat(chunks)
        return new Response(bytes, { status: response.status, headers: response.headers })
      }
      return pinnedMcpFetch(
        url,
        { ...init },
        (target) => [serverUrl.origin, issuer.origin].includes(target.origin),
        deadline
      )
    }
  }
  async begin(server: OAuthServer) {
    if (this.closed) throw Error('OAuth 服务已关闭')
    const issuer = new URL(server.oauth.issuer)
    const port = Number(this.env.AGENT_PORT || '3210')
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('OAuth 回调端口无效')
    const redirectUrl = 'http://127.0.0.1:' + port + '/api/tools/mcp/oauth/callback'
    const state = randomBytes(32).toString('base64url'),
      abort = new AbortController()
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(5 * 60_000)])
    let verifier = '',
      authorization: URL | undefined,
      storedState = '',
      information: OAuthAuthorizationServerInformation | undefined
    let tokens: OAuthTokens | undefined
    const provider: OAuthClientProvider = {
      redirectUrl,
      clientMetadata: {
        redirect_uris: [redirectUrl],
        application_type: 'native',
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code'],
        response_types: ['code'],
        client_name: 'Agent Workbench',
        ...(server.oauth.scope ? { scope: server.oauth.scope } : {}),
      },
      // 仅预注册 public client，不自动创建第三方账户或 DCR。
      clientInformation: () => ({ client_id: server.oauth.clientId, issuer: server.oauth.issuer }),
      tokens: () => undefined,
      saveTokens: (newTokens) => {
        tokens = newTokens
      },
      state: () => state,
      saveState: (value) => {
        storedState = value
      },
      storedState: () => storedState,
      saveCodeVerifier: (value) => {
        verifier = value
      },
      codeVerifier: () => verifier,
      authorizationServerInformation: () => information,
      saveAuthorizationServerInformation: (value) => {
        information = value
      },
      validateAuthorizationServerURL: (_resource, value) => {
        if (new URL(value).href !== issuer.href) throw Error('OAuth issuer 不匹配')
      },
      validateResourceURL: async (resource, supplied) => {
        if (
          !supplied ||
          new URL(supplied).href !== new URL(resource).href ||
          new URL(resource).href !== new URL(server.url).href
        )
          throw Error('OAuth resource 不匹配')
        return new URL(resource)
      },
      redirectToAuthorization: (url) => {
        if (
          url.origin !== issuer.origin ||
          url.username ||
          url.password ||
          url.hash ||
          url.searchParams.get('state') !== state ||
          url.searchParams.get('code_challenge_method') !== 'S256'
        )
          throw Error('OAuth 授权端点或 PKCE 不匹配')
        authorization = url
      },
    }
    for (const [k, v] of this.pending)
      if (v.expires < Date.now()) {
        v.abort.abort()
        this.pending.delete(k)
      }
    if (this.pending.size + this.active.size >= 8) throw Error('OAuth 授权繁忙')
    this.active.add(abort)
    let result
    try {
      result = await auth(provider, {
        serverUrl: server.url,
        scope: server.oauth.scope,
        fetchFn: this.transport(server, signal),
      })
    } finally {
      this.active.delete(abort)
    }
    signal.throwIfAborted()
    if (result !== 'REDIRECT' || !authorization || !verifier || !information || tokens)
      throw Error('OAuth 未能建立显式授权流程')
    const originalSave = provider.saveTokens
    provider.saveTokens = async (value) => {
      await originalSave(value)
      if (value.token_type.toLowerCase() !== 'bearer') throw Error('不支持的 OAuth Token 类型')
      const payload = tokenSchema.parse({
        key: key(server),
        accessToken: value.access_token,
        ...(value.expires_in && value.expires_in > 0
          ? { expiresAt: Date.now() + Math.min(value.expires_in * 1000, 86400000 * 365) }
          : {}),
      })
      const { path } = await tokenLocation(this.env, server, true)
      signal.throwIfAborted()
      writeCatalog(path, payload)
    }
    this.pending.set(state, { server, provider, signal, abort, expires: Date.now() + 5 * 60_000 })
    return authorization.href
  }
  async complete(state: string, code: string, issuer?: string) {
    const attempt = this.pending.get(state)
    if (!attempt || attempt.expires < Date.now() || attempt.signal.aborted)
      throw Error('OAuth state 无效或已过期')
    this.pending.delete(state) // 单次消费，即使交换失败也不重放。
    if (issuer && issuer !== attempt.server.oauth.issuer) {
      attempt.abort.abort()
      throw Error('OAuth issuer 不符')
    }
    this.active.add(attempt.abort)
    try {
      const result = await auth(attempt.provider, {
        serverUrl: attempt.server.url,
        authorizationCode: code,
        callbackState: state,
        callbackIssuer: issuer,
        scope: attempt.server.oauth.scope,
        fetchFn: this.transport(attempt.server, attempt.signal),
      })
      if (result !== 'AUTHORIZED') throw Error('OAuth 交换未确认')
    } finally {
      this.active.delete(attempt.abort)
      attempt.abort.abort()
    }
  }
  async forget(server: OAuthServer) {
    for (const [k, v] of this.pending)
      if (key(v.server) === key(server)) {
        v.abort.abort()
        this.pending.delete(k)
      }
    try {
      const { path } = await tokenLocation(this.env, server)
      await unlink(path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  close() {
    this.closed = true
    for (const abort of this.active) abort.abort()
    this.active.clear()
    for (const v of this.pending.values()) v.abort.abort()
    this.pending.clear()
  }
}
