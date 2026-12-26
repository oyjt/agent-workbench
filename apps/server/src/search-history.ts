import type { Entry } from '@agent-workbench/protocol/api'
import type { AppStore } from '@agent-workbench/core/storage/index'
import { stableHash } from '@agent-workbench/core/agent/prompt'

/** 按 Run 的真实历史边界关联来源，不能把上轮检索套给下一轮答案。 */
export function associateSources(history: Entry[], groups: ReturnType<AppStore['webSources']>) {
  for (const group of groups.toReversed()) {
    let position = history.findIndex(
      (entry) => entry.messageIndex !== undefined && entry.messageIndex > group.afterMessage
    )
    if (position < 0) position = history.length
    const answers = history
      .slice(0, position)
      .filter(
        (entry) =>
          entry.role === 'assistant' &&
          entry.messageIndex !== undefined &&
          entry.messageIndex > group.afterUser
      )
    if (!answers.length) {
      history.splice(position, 0, { role: 'sources', text: '来源', sources: group.sources })
      continue
    }
    const urls = new Set(group.sources.map((source) => source.url))
    for (const entry of answers) {
      entry.sources = group.sources
      entry.showSources = entry === answers.at(-1)
      entry.citationUrls = [
        ...new Set(
          group.citations
            .filter((citation) => citation.textHash === stableHash(entry.text))
            .flatMap((citation) => citation.urls)
            .filter((url) => urls.has(url))
        ),
      ]
    }
  }
  return history
}
