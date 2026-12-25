import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'

export function dataDirectory(env: NodeJS.ProcessEnv) {
  return env.AGENT_DATA_DIR || '.workbench/v8'
}
export function catalogPath(
  env: NodeJS.ProcessEnv,
  key: 'AGENT_PROFILES_FILE' | 'AGENT_WORKSPACES_FILE'
) {
  return (
    env[key] ||
    join(dataDirectory(env), key === 'AGENT_PROFILES_FILE' ? 'models.json' : 'workspaces.json')
  )
}
/** 受信任本地配置文件；读取失败不忽略，写入使用同目录原子替换。 */
export function readCatalog(path: string, required: boolean): unknown | undefined {
  if (!required && !existsSync(path)) return undefined
  try {
    if (statSync(path).size > 128 * 1024) throw Error()
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    throw Error('配置无效：目录文件无法读取或超过上限')
  }
}
export function writeCatalog(path: string, value: unknown) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const temporary = path + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
    renameSync(temporary, path)
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary)
  }
}
