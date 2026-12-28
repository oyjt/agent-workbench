import { Readability } from '@mozilla/readability'
import { parseHTML } from 'linkedom'
import TurndownService from 'turndown'
import { parentPort, workerData } from 'node:worker_threads'

const maximumText = 16000
const maxNodes = 20000
const maxDepth = 96

/** 在高复杂度选择器、Readability 和 Markdown 转换之前迭代检查 DOM。 */
function checkStructure(root: Node) {
  let count = 0
  let depth = 0
  let current: Node | null = root
  while (current) {
    if (++count > maxNodes || depth > maxDepth) throw Error('网页结构超过安全解析限制')
    if (current.firstChild) {
      current = current.firstChild
      depth++
    } else {
      while (current && current !== root && !current.nextSibling) {
        current = current.parentNode
        depth--
      }
      if (!current || current === root) break
      current = current.nextSibling
    }
  }
}

/** 仅处理已读取的内存正文，不执行脚本、不发起网络请求。 */
function extractHtml(body: string, url: string) {
  const { document } = parseHTML(body)
  checkStructure(document as unknown as Node)
  for (const node of document.querySelectorAll(
    'script,style,iframe,object,embed,form,svg,img,video,audio,link,meta'
  ))
    node.remove()
  const article = new Readability(document as unknown as Document, {
    charThreshold: 100,
    maxElemsToParse: 10000,
  }).parse()
  const title = (article?.title || document.title || url).slice(0, 500)
  const html = parseHTML(
    '<html><body>' + (article?.content || document.body?.innerHTML || '') + '</body></html>'
  ).document
  checkStructure(html as unknown as Node)
  for (const anchor of html.querySelectorAll('a[href]')) {
    try {
      const link = new URL(anchor.getAttribute('href')!, url)
      if (!['http:', 'https:'].includes(link.protocol) || link.username || link.password)
        throw Error()
      anchor.setAttribute('href', link.href)
    } catch {
      anchor.removeAttribute('href')
    }
  }
  const markdown = new TurndownService().turndown(html.body.innerHTML).trim()
  if (!markdown) throw Error('网页未提取到可阅读正文')
  return {
    title,
    content: markdown.slice(0, maximumText),
    truncated: markdown.length > maximumText,
  }
}

try {
  const { body, url } = workerData as { body: string; url: string }
  parentPort!.postMessage(extractHtml(body, url))
} catch (error) {
  const message = error instanceof Error ? error.message : ''
  parentPort!.postMessage({
    error: ['网页未提取到可阅读正文', '网页结构超过安全解析限制'].includes(message)
      ? message
      : '网页无法安全解析',
  })
}
