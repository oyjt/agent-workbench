import {
  artifactIdSchema,
  artifactNameSchema,
  artifactVersionSchema,
  type ArtifactMeta,
} from '@agent-workbench/protocol/artifacts'
import type { Entry } from '@agent-workbench/protocol/api'
import { toolOutput } from './tool-presentation.ts'

/** 只有真实工具保存成功的结果才可触发产物入口；仍须与当前会话目录核对。 */
export function savedWebArtifact(entry: Entry) {
  const output = toolOutput(entry.output)
  if (
    entry.role !== 'tool' ||
    !entry.callId ||
    entry.toolState !== 'output-available' ||
    !['artifact_create', 'artifact_update'].includes(entry.toolName ?? '') ||
    !output ||
    typeof output !== 'object' ||
    !('ok' in output) ||
    output.ok !== true ||
    !('artifact' in output)
  )
    return undefined
  const value = output.artifact
  if (
    !value ||
    typeof value !== 'object' ||
    !('id' in value) ||
    !('name' in value) ||
    !('version' in value)
  )
    return undefined
  const id = artifactIdSchema.safeParse(value.id)
  const name = artifactNameSchema.safeParse(value.name)
  const version = artifactVersionSchema.safeParse(value.version)
  if (
    !id.success ||
    !name.success ||
    !version.success ||
    !['html', 'svg'].includes(artifactFormat(name.data))
  )
    return undefined
  return { id: id.data, name: name.data, version: version.data }
}

export function verifiedWebArtifact(entry: Entry, catalog: ArtifactMeta[]) {
  const saved = savedWebArtifact(entry)
  return (
    saved &&
    catalog.find(
      (item) =>
        item.id === saved.id &&
        item.name === saved.name &&
        item.version >= saved.version &&
        !item.mediaType
    )
  )
}

/** 仅负责展示；原文、版本和下载内容从不经此转换后保存。 */
export function artifactFormat(name: string) {
  const extension = name.split('.').at(-1)?.toLowerCase()
  switch (extension) {
    case 'md':
      return 'markdown'
    case 'json':
      return 'json'
    case 'csv':
      return 'csv'
    case 'html':
      return 'html'
    case 'svg':
      return 'svg'
    case 'css':
      return 'css'
    case 'js':
      return 'javascript'
    case 'ts':
      return 'typescript'
    case 'py':
      return 'python'
    case 'yaml':
    case 'yml':
      return 'yaml'
    default:
      return 'text'
  }
}

export function prettyJson(content: string): string | undefined {
  try {
    JSON.parse(content)
    // 只调整空白，不经数值转换或对象重建，保留大整数、重复键和字面量。
    const tokens = content.match(/"(?:\\.|[^"\\])*"|[{}[\],:]|[^\s"{}[\],:]+/g) ?? []
    let depth = 0
    let result = ''
    const indent = () => '\n' + '  '.repeat(depth)
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]
      if (token === '{' || token === '[') {
        result += token
        depth++
        if (tokens[i + 1] !== '}' && tokens[i + 1] !== ']') result += indent()
      } else if (token === '}' || token === ']') {
        depth--
        if (tokens[i - 1] !== '{' && tokens[i - 1] !== '[') result += indent()
        result += token
      } else if (token === ',') result += ',' + indent()
      else if (token === ':') result += ': '
      else result += token
      if (depth > 64 || result.length > 128 * 1024) return undefined
    }
    return result
  } catch {
    return undefined
  }
}

/** 使用比正文内任何连续围栏都长的标记，防止文本逸出为 Markdown。 */
export function codeMarkdown(content: string, language: 'typescript' | 'python' | 'yaml') {
  const longest = (pattern: RegExp) =>
    Math.max(2, ...Array.from(content.matchAll(pattern), (match) => match[0].length))
  const backticks = longest(/`+/g)
  const tildes = longest(/~+/g)
  const length = Math.min(backticks, tildes) + 1
  if (length > 64) return undefined
  const fence = (backticks <= tildes ? '`' : '~').repeat(length)
  return fence + language + '\n' + content + '\n' + fence
}

export const maxCsvRows = 100
export const maxCsvColumns = 24
export type CsvPreview = { rows: string[][]; truncated: boolean }

/** 支持引号、转义双引号、CRLF、BOM 与多行字段；始终扫描原文校验结构，限制渲染量。 */
export function parseCsv(source: string): CsvPreview | undefined {
  const text = source.replace(/^\uFEFF/, '')
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let count = 0
  let truncated = false
  let state: 'start' | 'plain' | 'quoted' | 'closed' = 'start'
  const appendField = () => {
    if (count < maxCsvColumns && rows.length < maxCsvRows) row.push(field)
    else truncated = true
    count++
    field = ''
    state = 'start'
  }
  const appendRow = () => {
    appendField()
    if (rows.length < maxCsvRows) rows.push(row)
    else truncated = true
    row = []
    count = 0
  }
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (state === 'quoted') {
      if (char !== '"') field += char
      else if (text[i + 1] === '"') {
        field += '"'
        i++
      } else state = 'closed'
      continue
    }
    if (char === ',') appendField()
    else if (char === '\r' || char === '\n') {
      appendRow()
      if (char === '\r' && text[i + 1] === '\n') i++
    } else if (state === 'closed') return undefined
    else if (char === '"') {
      if (state !== 'start') return undefined
      state = 'quoted'
    } else {
      field += char
      state = 'plain'
    }
  }
  if (state === 'quoted') return undefined
  if (state !== 'start' || count > 0) appendRow()
  return { rows, truncated }
}
