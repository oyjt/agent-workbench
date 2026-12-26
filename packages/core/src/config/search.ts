import { join } from 'node:path'
import { searchSettingsSchema, type SearchSettings } from '@agent-workbench/protocol/search'
import { dataDirectory, readCatalog, writeCatalog } from './catalog-file.ts'

const settingsPath = (env: NodeJS.ProcessEnv) => join(dataDirectory(env), 'search.json')
/** 迁移旧独立搜索配置为关闭原生搜索，避免未经授权切换计费服务。 */
function migrateSearchSettings(value: unknown) {
  if (!value || typeof value !== 'object') return value
  const legacy = value as Record<string, unknown>
  if (legacy.provider === 'tavily' || legacy.provider === 'searxng')
    return { provider: 'none', mode: legacy.mode }
  return value
}
export function loadSearchSettings(env: NodeJS.ProcessEnv = process.env): SearchSettings {
  const value =
    (env.AGENT_SEARCH_SETTINGS_JSON
      ? JSON.parse(env.AGENT_SEARCH_SETTINGS_JSON)
      : readCatalog(settingsPath(env), false)) ?? {
      provider: env.AGENT_SEARCH_PROVIDER ?? 'none',
      mode: env.AGENT_SEARCH_MODE ?? 'auto',
    }
  return searchSettingsSchema.parse(migrateSearchSettings(value))
}
export function saveSearchSettings(env: NodeJS.ProcessEnv, value: unknown) {
  const settings = searchSettingsSchema.parse(value)
  writeCatalog(settingsPath(env), settings)
  return settings
}
