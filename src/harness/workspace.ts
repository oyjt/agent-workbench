import { lstat, realpath, open, readdir } from 'node:fs/promises'
import { constants } from 'node:fs'
import { resolve, relative, isAbsolute, sep } from 'node:path'
import { z } from 'zod'
import type { ToolRegistry } from './tools.ts'

const forbidden = /^(?:\.|node_modules$|dist$|.*\.(?:pem|key|p12|pfx|sqlite|db)(?:-wal|-shm)?$|.*(?:credentials|secrets|token).*)/i
const maxBytes = 64 * 1024

export class Workspace {
  readonly root: string
  constructor(root: string) { this.root = root }
  static async open(root: string) {
    const canonical = await realpath(root)
    if (!(await lstat(canonical)).isDirectory()) throw Error('工作区必须是目录')
    return new Workspace(canonical)
  }

  // 拒绝绝对路径、越界、隐藏文件、符号链接与常见密钥文件。
  async path(input: string) {
    if (!input || input.includes('\0') || isAbsolute(input) || input.includes('\\')) throw Error('工作区路径无效')
    const parts = input.split('/').filter(x => x && x !== '.')
    if (parts.some(x => x === '..' || forbidden.test(x))) throw Error('工作区路径禁止访问')
    const candidate = resolve(this.root, ...parts)
    const rel = relative(this.root, candidate)
    if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) throw Error('工作区路径越界')
    let cursor = this.root
    for (const part of parts) {
      cursor = resolve(cursor, part)
      if ((await lstat(cursor)).isSymbolicLink()) throw Error('不访问符号链接')
    }
    if (await realpath(candidate) !== candidate) throw Error('工作区路径已变化')
    return candidate
  }

  async list(input: string) {
    const path = await this.path(input)
    const entries = await readdir(path, { withFileTypes: true })
    return entries.filter(e => !forbidden.test(e.name) && (e.isDirectory() || e.isFile()))
      .sort((a,b) => a.name.localeCompare(b.name)).slice(0, 200)
      .map(e => ({ name: e.name, type: e.isDirectory() ? 'directory' : 'file' }))
  }

  async read(input: string) {
    const path = await this.path(input)
    const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxBytes) throw Error('只读普通小型文本文件')
      const buffer = Buffer.alloc(maxBytes + 1)
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
      if (bytesRead > maxBytes || buffer.subarray(0, bytesRead).includes(0)) throw Error('文件过大或非文本')
      return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, bytesRead))
    } finally { await handle.close() }
  }
}

export function addWorkspaceTools(registry: ToolRegistry, workspace: Workspace) {
  const schema = z.object({ path: z.string().min(1).max(1024) }).strict()
  registry.register('list_files', { description: '列出已配置工作区中的目录，使用相对路径 . 查看根目录', schema, permission: 'ask', execute: ({ path }) => workspace.list(path) })
  registry.register('read_file', { description: '读取工作区相对路径下的文本文件', schema, permission: 'ask', execute: ({ path }) => workspace.read(path) })
}
