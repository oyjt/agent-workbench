import { describe, expect, it } from 'vitest'
import {
  artifactFormat,
  codeMarkdown,
  parseCsv,
  prettyJson,
} from '../apps/web/lib/artifact-preview.ts'

describe('产物预览纯函数', () => {
  it('只支持现有受控文本扩展名，HTML 不参与执行', () => {
    expect(
      ['md', 'json', 'csv', 'ts', 'py', 'yml', 'html', 'svg', 'js', 'css', 'exe'].map((ext) =>
        artifactFormat('a.' + ext)
      )
    ).toEqual([
      'markdown',
      'json',
      'csv',
      'typescript',
      'python',
      'yaml',
      'html',
      'svg',
      'javascript',
      'css',
      'text',
    ])
  })
  it('格式化 JSON 对象和标量，错误回退而不改变内容', () => {
    expect(prettyJson('{"x":1}')).toBe('{\n  "x": 1\n}')
    expect(prettyJson('"hello"')).toBe('"hello"')
    expect(prettyJson('{"x":')).toBeUndefined()
    expect(prettyJson('null')).toBe('null')
    expect(prettyJson('{"id":9007199254740993,"id":1e40}')).toBe(
      '{\n  "id": 9007199254740993,\n  "id": 1e40\n}'
    )
    expect(prettyJson('['.repeat(65) + ']'.repeat(65))).toBeUndefined()
  })
  it('处理 BOM、CRLF、引号、空字段、多行和公式文本', () => {
    expect(parseCsv('\uFEFFname,note,empty\r\n"张三","a,""b""\r\nc",\r\n=1+1,,z\n')).toEqual({
      rows: [
        ['name', 'note', 'empty'],
        ['张三', 'a,"b"\r\nc', ''],
        ['=1+1', '', 'z'],
      ],
      truncated: false,
    })
    expect(parseCsv('')).toEqual({ rows: [], truncated: false })
    expect(parseCsv('""')).toEqual({ rows: [['']], truncated: false })
    expect(parseCsv('"unterminated')).toBeUndefined()
    expect(parseCsv('"a"b,x')).toBeUndefined()
    expect(parseCsv('x"y')).toBeUndefined()
  })
  it('限制表格渲染数量但检查剩余结构', () => {
    const row = Array.from({ length: 30 }, (_, i) => String(i)).join(',')
    const source = (row + '\n').repeat(101)
    const result = parseCsv(source)
    expect(result?.truncated).toBe(true)
    expect(result?.rows).toHaveLength(100)
    expect(result?.rows[0]).toHaveLength(24)
    expect(parseCsv(source + '"bad')).toBeUndefined()
  })
  it('代码预览围栏不会因源代码内标记提前结束', () => {
    const text = '```\n<img src="https://evil.example">\n~~~~'
    expect(codeMarkdown(text, 'typescript')).toBe('````typescript\n' + text + '\n````')
    expect(codeMarkdown('`'.repeat(64) + '~'.repeat(64), 'python')).toBeUndefined()
  })
})
