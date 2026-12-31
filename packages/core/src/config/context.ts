import { join } from 'node:path'
import { contextSettingsSchema, type ContextSettings } from '@agent-workbench/protocol/context'
import { dataDirectory, readCatalog, writeCatalog } from './catalog-file.ts'

const settingsPath = (env: NodeJS.ProcessEnv) => join(dataDirectory(env), 'context.json')
/** 只有明确保存的 true 才启用，默认关闭；不改变冻结权限配置。 */
export function loadContextSettings(env: NodeJS.ProcessEnv = process.env): ContextSettings {
  return contextSettingsSchema.parse(
    readCatalog(settingsPath(env), false) ?? { autoCompact: false }
  )
}
export function saveContextSettings(env: NodeJS.ProcessEnv, value: unknown) {
  const settings = contextSettingsSchema.parse(value)
  writeCatalog(settingsPath(env), settings)
  return settings
}
