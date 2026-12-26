import { describe, expect, it } from 'vitest'
import {
  composerToken,
  removeComposerToken,
  shortcutCommands,
} from '../apps/web/lib/composer-shortcuts.ts'
describe('Composer 快捷指令解析', () => {
  it('只识别边界、光标处 @，精确保留其他文本', () => {
    const text = '请分析 @index 后续文本'
    const caret = text.indexOf(' 后续')
    const token = composerToken(text, caret)!
    expect(token).toMatchObject({ kind: 'mention', query: 'index' })
    expect(removeComposerToken(text, token)).toEqual({ text: '请分析  后续文本', caret: 4 })
    expect(composerToken('user@example.com', 16)).toBeUndefined()
    expect(composerToken('https://abc/@name', 17)).toBeUndefined()
    expect(composerToken('@filename', 3)).toBeUndefined()
    expect(composerToken('@项目/src', 7)?.query).toBe('项目/src')
  })
  it('仅识别首部独立 slash 命令，允许列表没有 Shell 或任意运行', () => {
    expect(composerToken('/files', 6)).toEqual({
      kind: 'command',
      query: 'files',
      start: 0,
      end: 6,
    })
    expect(composerToken('  /files', 8)).toBeUndefined()
    expect(composerToken('/files other', 12)).toBeUndefined()
    expect(composerToken('/files', 3)).toBeUndefined()
    expect(shortcutCommands.map((command) => command.id)).toEqual([
      'new',
      'files',
      'tasks',
      'compact',
      'settings',
      'memory',
      'tools',
    ])
    expect(shortcutCommands.some((command) => command.id.startsWith('unknown'))).toBe(false)
  })
})
