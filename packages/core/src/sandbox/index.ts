import { lstat, readdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { createJustBashNetworkSandboxSession } from '@ai-sdk/sandbox-just-bash'
import { readBoundedText } from '../tools/safe-files.ts'

const ignored = /^(?:\.|node_modules$|dist$|build$|coverage$|.*(?:secret|credential|password|token|private[-_]?key|api[-_]?key).*)/i
const extension = /\.(?:txt|md|json|ts|tsx|js|jsx|mjs|cjs|css|html|yml|yaml|toml|vue|py|sh|sql|xml)$/i
const possibleSecret = /-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:api[_-]?key|password|access[_-]?token|client[_-]?secret)["']?\s*[:=]\s*["']?[^\s"']{8,}/i

type Snapshot = { path: string; content: string }[]

// 复制经筛选的小型文本；不把宿主目录直接挂进解释器，更不会回写。
export async function snapshotWorkspace(directory: string): Promise<Snapshot> {
  const root = await realpath(directory)
  if (!(await lstat(root)).isDirectory()) throw Error('工作区必须是目录')
  const files: Snapshot = []
  let bytes = 0
  let visited = 0
  async function walk(dir: string, relative: string, depth: number) {
    if (depth > 8 || visited >= 1000 || files.length >= 100 || bytes >= 1_000_000) return
    if (await realpath(dir) !== dir) return
    for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a,b)=>a.name.localeCompare(b.name))) {
      if (++visited > 1000 || files.length >= 100 || bytes >= 1_000_000) break
      if (ignored.test(entry.name) || entry.isSymbolicLink() || !/^[\p{L}\p{N}_. -]+$/u.test(entry.name)) continue
      const path = join(dir, entry.name), rel = relative ? relative + '/' + entry.name : entry.name
      if (entry.isDirectory()) { await walk(path, rel, depth+1); continue }
      if (!entry.isFile() || !extension.test(entry.name)) continue
      try {
        const content = await readBoundedText(root, path, 64*1024)
        const size = Buffer.byteLength(content)
        if (possibleSecret.test(content) || bytes+size > 1_000_000) continue
        files.push({path:rel,content}); bytes+=size
      } catch { /* 忽略不可安全读取的文件 */ }
    }
  }
  await walk(root, '', 0)
  return files
}

export async function openVirtualSandbox(directory?: string) {
  const snapshot = directory ? await snapshotWorkspace(directory) : []
  // 官方沙箱是虚拟 Bash 解释器，不建立宿主机子进程或 OS 隔离。
  const session = await createJustBashNetworkSandboxSession({cwd:'/work',timeoutMs:10_000,maxCommandCount:1000})
  const sandbox = session.restricted()
  try {
    for (const file of snapshot) {
      const path = '/work/' + file.path
      const parent = path.slice(0,path.lastIndexOf('/'))
      const mkdir = await sandbox.run({command:"mkdir -p '"+parent+"'"})
      if (mkdir.exitCode !== 0) throw Error('虚拟目录创建失败')
      await sandbox.writeTextFile({path,content:file.content})
    }
    return {sandbox,fileCount:snapshot.length,close:async()=>{await session.destroy()}}
  } catch (error) { await session.destroy(); throw error }
}
