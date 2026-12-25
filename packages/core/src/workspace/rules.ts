import { realpath, lstat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { readBoundedText } from '../tools/safe-files.ts'
/** 用户显式提供的全局规则，不将文本变为权限。 */
export async function globalRules(path?: string) {
  if (!path) return ''
  const target = await realpath(path)
  if ((await lstat(path)).isSymbolicLink()) throw Error('全局规则不接受符号链接')
  return await readBoundedText(dirname(target), target, 16_000)
}
