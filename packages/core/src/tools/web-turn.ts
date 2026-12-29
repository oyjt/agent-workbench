import type { ToolSet } from 'ai'
import type { AppStore, ChatRun } from '../storage/index.ts'
import { publicUrl } from './web-fetch.ts'
import { isPublicWebRead } from './public-web-read.ts'

function canonical(value: string) {
  try {
    const url = new URL(value)
    if (!['http:', 'https:'].includes(url.protocol)) return undefined
    url.hash = ''
    return url.href
  } catch {
    return undefined
  }
}
export function suppliedUrlGroups(run: ChatRun) {
  const latest = run.messages.findLast(
    (message) =>
      message.role === 'user' &&
      !(
        typeof message.content === 'string' &&
        (message.content.startsWith('[Workbench 当前运行上下文数据') ||
          message.content.startsWith('[Workbench 续写]'))
      )
  )
  const text =
    typeof latest?.content === 'string'
      ? latest.content
      : (latest?.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])) ?? []).join(
          '\n'
        )
  const candidates = text.match(/https?:[/][/][^\s<>"'`，。；！？、）】》]+/gi) ?? []
  return candidates
    .map((value) => {
      let raw = value
      // Markdown/自然语言中的外层括号不属于 URL；配对括号保留。
      while (
        raw.endsWith(')') &&
        (raw.match(/[)]/g)?.length ?? 0) > (raw.match(/[(]/g)?.length ?? 0)
      )
        raw = raw.slice(0, -1)
      // 裸链接后的常见句末标点保留原值及去标点候选；带查询参数的 URL 不猜测改写。
      const stripped = raw.includes('?') ? raw : raw.replace(/[.,;!]+$/, '')
      return new Set([canonical(raw), canonical(stripped)].filter((url): url is string => !!url))
    })
    .filter((group) => group.size > 0)
}
function suppliedUrls(run: ChatRun) {
  return new Set(suppliedUrlGroups(run).flatMap((group) => [...group]))
}
export function hasSuppliedWebUrl(run: ChatRun) {
  return suppliedUrls(run).size > 0
}
/** 用户给出明确链接时只读取原链接或本轮真实来源；不跟随模型自行猜测的路径。 */
export function protectWebTurn(tools: ToolSet, store: AppStore, run: ChatRun): ToolSet {
  const definition = tools.web_fetch
  const execute = definition?.execute
  if (!execute || !isPublicWebRead('web_fetch', definition)) return tools
  const supplied = suppliedUrls(run)
  return {
    ...tools,
    web_fetch: {
      ...definition,
      execute: async (input, options) => {
        const value = (input as { url: string }).url
        // 仍先运行完整 SSRF 地址校验；下层会锁定 DNS 并校验每次跳转。
        const url = publicUrl(value).href
        if (
          supplied.size &&
          !supplied.has(url) &&
          !store.webRunSources(run.id).some((entry) => canonical(entry.url) === url)
        )
          throw Error('不读取猜测的网址；仅可使用用户给出的链接或本轮真实检索来源')
        store.claimWebFetch(run.id, url)
        return execute(input, options)
      },
    },
  }
}
