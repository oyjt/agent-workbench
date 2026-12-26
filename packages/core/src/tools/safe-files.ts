import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { isAbsolute, relative, sep } from 'node:path'

// 显式选定目录的普通文本文件；不跟随链接、不读取硬链接及超大文件。
export async function readBoundedText(root: string, path: string, maxBytes: number) {
  const rel = relative(root, path)
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) throw Error('文件越界')
  if ((await lstat(path)).isSymbolicLink() || (await realpath(path)) !== path)
    throw Error('拒绝链接')
  const handle = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  )
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxBytes)
      throw Error('拒绝非普通文件或超大文件')
    const bytes = Buffer.alloc(maxBytes + 1)
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0)
    const current = await lstat(path)
    if (
      current.isSymbolicLink() ||
      current.dev !== stat.dev ||
      current.ino !== stat.ino ||
      current.nlink !== 1 ||
      current.size !== stat.size ||
      current.mtimeMs !== stat.mtimeMs ||
      current.ctimeMs !== stat.ctimeMs ||
      bytesRead !== stat.size ||
      (await realpath(path)) !== path
    )
      throw Error('读取期间文件路径已变化')
    if (bytesRead > maxBytes || bytes.subarray(0, bytesRead).includes(0))
      throw Error('拒绝超大或二进制文件')
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      bytes.subarray(0, bytesRead)
    )
  } finally {
    await handle.close()
  }
}
