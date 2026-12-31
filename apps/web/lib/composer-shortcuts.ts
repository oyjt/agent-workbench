export type ComposerToken = {
  kind: 'mention' | 'command'
  query: string
  start: number
  end: number
}

/** 只识别当前光标前的 @ 独立词和输入框开头的 / 命令；邮件、URL 与后续文本不触发。 */
export function composerToken(text: string, caret: number): ComposerToken | undefined {
  if (caret < 0 || caret > text.length) return undefined
  if (caret === text.length && /^\/[a-z0-9_-]*$/i.test(text))
    return { kind: 'command', query: text.slice(1).toLowerCase(), start: 0, end: caret }
  const match = text.slice(0, caret).match(/(?:^|\s)@([^\s@]{0,100})$/u)
  if (!match) return undefined
  const query = match[1]
  const start = caret - query.length - 1
  // 光标在词中间时不删除其余内容，保留用户控制。
  if (text[caret] && !/\s/u.test(text[caret])) return undefined
  return { kind: 'mention', query, start, end: caret }
}
export function removeComposerToken(text: string, token: ComposerToken) {
  return { text: text.slice(0, token.start) + text.slice(token.end), caret: token.start }
}
export const shortcutCommands = [
  { id: 'new', title: '新对话', description: '打开空白会话，不自动发送' },
  { id: 'files', title: '工作区文件', description: '打开当前工作区的文件面板' },
  { id: 'compact', title: '压缩上下文', description: '打开确认界面，不直接执行' },
  { id: 'settings', title: '设置', description: '打开工作台设置' },
  { id: 'memory', title: '记忆', description: '打开已保存记忆' },
  { id: 'skill', title: '引用技能', description: '选择已确认的技能版本' },
  { id: 'tools', title: '扩展管理', description: '管理 Skills、MCP、插件与当前工具权限' },
] as const
export type ShortcutCommand = (typeof shortcutCommands)[number]['id']
