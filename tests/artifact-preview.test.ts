import { describe, expect, it } from 'vitest'
import {
  codeMarkdown,
  parseCsv,
  prettyJson,
  verifiedWebArtifact,
} from '../apps/web/lib/artifact-preview.ts'

describe('产物预览纯函数', () => {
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

it('网页产物卡仅绑定当前会话中真实保存成功的 HTML/SVG，不信任回答和失败工具', () => {
  const artifact = {
    id: 'b9f59ffa-8899-4b2b-acac-6e646a2f923b',
    name: '交付.html',
    version: 2,
    created: 1,
    updated: 2,
    size: 32,
  }
  const entry = {
    role: 'tool' as const,
    text: '',
    toolName: 'artifact_create',
    callId: 'call-1',
    toolState: 'output-available' as const,
    output: { ok: true, artifact: { ...artifact, version: 1 } },
  }
  expect(verifiedWebArtifact(entry, [artifact])).toEqual(artifact)
  expect(
    verifiedWebArtifact({ ...entry, output: { type: 'json', value: entry.output } }, [artifact])
  ).toEqual(artifact)
  expect(verifiedWebArtifact(entry, [])).toBeUndefined()
  expect(verifiedWebArtifact({ ...entry, role: 'assistant' }, [artifact])).toBeUndefined()
  expect(verifiedWebArtifact({ ...entry, toolState: 'output-error' }, [artifact])).toBeUndefined()
  expect(
    verifiedWebArtifact({ ...entry, output: { ok: false, artifact } }, [artifact])
  ).toBeUndefined()
  expect(
    verifiedWebArtifact({ ...entry, output: { ok: true, artifact: { ...artifact, version: 3 } } }, [
      artifact,
    ])
  ).toBeUndefined()
  expect(verifiedWebArtifact(entry, [{ ...artifact, name: 'other.html' }])).toBeUndefined()
})
