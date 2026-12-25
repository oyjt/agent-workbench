import { join } from 'node:path'
import { searchSettingsSchema, type SearchSettings } from '@agent-workbench/protocol/search'
import { dataDirectory, readCatalog, writeCatalog } from './catalog-file.ts'

const settingsPath = (env: NodeJS.ProcessEnv) => join(dataDirectory(env), 'search.json')
/** 搜索服务地址由本地用户显式选择，模型不能指定替代 endpoint 或密钥。 */
export function loadSearchSettings(env: NodeJS.ProcessEnv = process.env): SearchSettings {
  return searchSettingsSchema.parse(
    (env.AGENT_SEARCH_SETTINGS_JSON
      ? JSON.parse(env.AGENT_SEARCH_SETTINGS_JSON)
      : readCatalog(settingsPath(env), false)) ?? {
      provider: env.AGENT_SEARCH_PROVIDER ?? 'none',
      mode: env.AGENT_SEARCH_MODE ?? 'auto',
      ...(env.AGENT_SEARCH_PROVIDER === 'searxng' && env.AGENT_SEARXNG_URL
        ? { endpoint: env.AGENT_SEARXNG_URL }
        : {}),
      ...(env.AGENT_SEARCH_PROVIDER === 'tavily'
        ? { apiKeyEnv: env.AGENT_TAVILY_KEY_ENV || 'TAVILY_API_KEY' }
        : {}),
    }
  )
}
export function saveSearchSettings(env: NodeJS.ProcessEnv, value: unknown) {
  const settings = searchSettingsSchema.parse(value)
  writeCatalog(settingsPath(env), settings)
  return settings
}
