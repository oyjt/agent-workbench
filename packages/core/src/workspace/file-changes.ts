import type { ToolSet } from 'ai'
import type { FileChangeProposal } from '@agent-workbench/protocol/api'

const nativePreview = Symbol('native workspace write preview')
type Preview = (input: unknown) => Promise<FileChangeProposal>
/** 私有且可枚举标记跨越受信任的 SDK 包装层；不能由工具名称或远端返回值推断本机文件变更。 */
export function trackWorkspaceWrite<T extends ToolSet[string]>(definition: T, preview: Preview): T {
  return Object.assign(definition, { [nativePreview]: preview })
}
export function workspaceWritePreview(
  definition: ToolSet[string] | undefined
): Preview | undefined {
  return (definition as { [nativePreview]?: Preview } | undefined)?.[nativePreview]
}

const MAX_DIFF_BYTES = 32 * 1024
const MAX_CELLS = 1_000_000
const lines = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? []
/** 真实逐行 LCS 差异；以完整文件作为一个 hunk，超预算只返回可核实的元数据。 */
export function unifiedFileDiff(path: string, before: string | null, after: string | null) {
  const a = lines(before ?? ''),
    b = lines(after ?? '')
  if (before === after) return { added: 0, removed: 0, diff: '' }
  if ((a.length + 1) * (b.length + 1) > MAX_CELLS) return { added: null, removed: null, diff: null }
  const width = b.length + 1
  const table = new Uint32Array((a.length + 1) * width)
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      table[i * width + j] =
        a[i] === b[j]
          ? 1 + table[(i + 1) * width + j + 1]
          : Math.max(table[(i + 1) * width + j], table[i * width + j + 1])
  let i = 0,
    j = 0,
    added = 0,
    removed = 0
  const edits: string[] = []
  function line(prefix: string, value: string) {
    edits.push(prefix + value + (value.endsWith('\n') ? '' : '\n\\ No newline at end of file\n'))
  }
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      line(' ', a[i++])
      j++
    } else if (
      i < a.length &&
      (j === b.length || table[(i + 1) * width + j] >= table[i * width + j + 1])
    ) {
      line('-', a[i++])
      removed++
    } else {
      line('+', b[j++])
      added++
    }
  }
  const patch =
    '--- ' +
    (before === null ? '/dev/null' : 'a/' + path) +
    '\n+++ ' +
    (after === null ? '/dev/null' : 'b/' + path) +
    '\n@@ -' +
    (a.length ? '1' : '0') +
    ',' +
    a.length +
    ' +' +
    (b.length ? '1' : '0') +
    ',' +
    b.length +
    ' @@\n' +
    edits.join('')
  return { added, removed, diff: Buffer.byteLength(patch) <= MAX_DIFF_BYTES ? patch : null }
}
