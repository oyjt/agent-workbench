import { z } from 'zod'
export const tokenNames = [
  'background',
  'foreground',
  'card',
  'primary',
  'primaryForeground',
  'accent',
  'border',
  'muted',
  'mutedForeground',
  'success',
  'warning',
  'error',
  'sidebar',
  'message',
  'tool',
  'code',
  'codeForeground',
  'diffAdd',
  'diffRemove',
  'syntaxKeyword',
  'syntaxString',
  'syntaxComment',
] as const
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/)
const tokensSchema = z.strictObject(
  Object.fromEntries(tokenNames.map((t) => [t, color])) as Record<
    (typeof tokenNames)[number],
    typeof color
  >
)
export const themeSchema = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/),
  name: z.string().trim().min(1).max(48),
  mode: z.enum(['light', 'dark']),
  tokens: tokensSchema,
})
export type Theme = z.infer<typeof themeSchema>
const light: Theme['tokens'] = {
  background: '#ffffff',
  foreground: '#25282d',
  card: '#ffffff',
  primary: '#1669b8',
  primaryForeground: '#ffffff',
  accent: '#edf3fa',
  border: '#e2e5ea',
  muted: '#f4f5f7',
  mutedForeground: '#636b78',
  success: '#16845b',
  warning: '#b67512',
  error: '#be3a48',
  sidebar: '#f7f8fa',
  message: '#f0f4f9',
  tool: '#f5f6f8',
  code: '#f4f5f7',
  codeForeground: '#242e3f',
  diffAdd: '#e4f5dc',
  diffRemove: '#fbe4e6',
  syntaxKeyword: '#7139ad',
  syntaxString: '#14714f',
  syntaxComment: '#687386',
}
const dark: Theme['tokens'] = {
  background: '#14171d',
  foreground: '#e9edf4',
  card: '#1d222b',
  primary: '#8ba5ff',
  primaryForeground: '#151b2d',
  accent: '#29334a',
  border: '#353c4b',
  muted: '#242a35',
  mutedForeground: '#a4afc0',
  success: '#60d39b',
  warning: '#f5b85b',
  error: '#ff8898',
  sidebar: '#191d25',
  message: '#273249',
  tool: '#222934',
  code: '#171c26',
  codeForeground: '#e6eaf2',
  diffAdd: '#243e32',
  diffRemove: '#482b35',
  syntaxKeyword: '#c6a0ff',
  syntaxString: '#8ad7ad',
  syntaxComment: '#99a5ba',
}
function theme(
  id: string,
  name: string,
  mode: 'light' | 'dark',
  overrides: Partial<Theme['tokens']> = {}
): Theme {
  return themeSchema.parse({
    id,
    name,
    mode,
    tokens: { ...(mode === 'light' ? light : dark), ...overrides },
  })
}
export type ThemeMode = 'light' | 'dark'
export type ThemeFamily = { id: string; name: string; light: Theme; dark: Theme }
type Palette = Partial<Theme['tokens']>
/** 同一视觉风格独立提供明暗色板；不绑定模型供应商。 */
function family(id: string, name: string, day: Palette = {}, night: Palette = {}): ThemeFamily {
  return {
    id,
    name,
    light: theme(id + '-light', name, 'light', day),
    dark: theme(id + '-dark', name, 'dark', night),
  }
}
export const themeFamilies: ThemeFamily[] = [
  family(
    'neutral',
    'Neutral · 默认',
    {
      foreground: '#171717',
      sidebar: '#fafafa',
      primary: '#333333',
      accent: '#efefef',
      muted: '#f5f5f5',
      border: '#e5e5e5',
      mutedForeground: '#737373',
      message: '#f5f5f5',
      tool: '#f5f5f5',
      code: '#f5f5f5',
    },
    {
      background: '#0a0a0a',
      foreground: '#fafafa',
      card: '#171717',
      sidebar: '#171717',
      primary: '#dedede',
      primaryForeground: '#171717',
      muted: '#202020',
      accent: '#292929',
      border: '#303030',
      mutedForeground: '#a3a3a3',
      message: '#202020',
      tool: '#202020',
      code: '#171717',
    }
  ),
  family(
    'zinc',
    'Zinc',
    { primary: '#3f3f46', sidebar: '#f4f4f5', message: '#f4f4f5', accent: '#e4e4e7' },
    {
      primary: '#d4d4d8',
      primaryForeground: '#18181b',
      sidebar: '#18181b',
      accent: '#27272a',
      message: '#27272a',
    }
  ),
  family(
    'blue',
    'Blue',
    { primary: '#315f9b', sidebar: '#f3f7fc', message: '#edf4fc', accent: '#e4eefb' },
    {
      primary: '#a7c9ff',
      primaryForeground: '#14243c',
      sidebar: '#171e29',
      accent: '#293950',
      message: '#25344a',
    }
  ),
  family(
    'sage',
    'Sage',
    { primary: '#416748', sidebar: '#f5f8f4', message: '#edf4ea', accent: '#e3eee1' },
    {
      primary: '#b2d6b1',
      primaryForeground: '#1c3321',
      sidebar: '#1b241d',
      accent: '#2b3e2e',
      message: '#283b2c',
    }
  ),
  family(
    'rose',
    'Rose',
    { primary: '#9d4362', sidebar: '#fcf5f6', message: '#f9edf1', accent: '#f3e2e8' },
    {
      primary: '#efb8c9',
      primaryForeground: '#391b26',
      sidebar: '#2b1b22',
      accent: '#422a36',
      message: '#3d2831',
    }
  ),
  family(
    'violet',
    'Violet',
    { primary: '#7153a1', sidebar: '#f8f5fc', message: '#f1ebf9', accent: '#eae1f5' },
    {
      primary: '#cbb6f5',
      primaryForeground: '#2a1c42',
      sidebar: '#241d30',
      accent: '#3b2d52',
      message: '#342847',
    }
  ),
  family(
    'workbench',
    'Workbench',
    {},
    { primary: '#85b8f7', primaryForeground: '#102238', accent: '#29354a', message: '#263246' }
  ),
  family(
    'chatgpt',
    'ChatGPT 风格',
    {
      primary: '#242424',
      accent: '#f1f1f1',
      sidebar: '#f7f7f7',
      message: '#f4f4f4',
      foreground: '#202020',
      border: '#e6e6e6',
      muted: '#f6f6f6',
      mutedForeground: '#595959',
      code: '#f5f5f5',
    },
    {
      background: '#212121',
      card: '#272727',
      sidebar: '#171717',
      foreground: '#f3f3f3',
      primary: '#f5f5f5',
      primaryForeground: '#171717',
      accent: '#343434',
      message: '#303030',
      border: '#414141',
      muted: '#303030',
      mutedForeground: '#b0b0b0',
      code: '#1a1a1a',
    }
  ),
  family(
    'claude',
    'Claude 风格',
    {
      background: '#faf9f5',
      card: '#fffdf9',
      sidebar: '#f1eee7',
      foreground: '#29251f',
      primary: '#a54b30',
      accent: '#f0e8dd',
      border: '#e5ddd1',
      muted: '#f4efe7',
      mutedForeground: '#665b50',
      message: '#f0e9de',
      code: '#f2ede5',
    },
    {
      background: '#26231f',
      card: '#302c27',
      sidebar: '#201d19',
      foreground: '#f5eee3',
      primary: '#e69a7b',
      primaryForeground: '#2a1d17',
      accent: '#44372e',
      border: '#4f4438',
      muted: '#37302a',
      mutedForeground: '#c7b9aa',
      message: '#3d342c',
      code: '#211e1a',
    }
  ),
  family(
    'deepseek',
    'DeepSeek 风格',
    {
      primary: '#2457d5',
      accent: '#ecf2ff',
      sidebar: '#f3f6fc',
      message: '#edf3ff',
      border: '#dce4f5',
      muted: '#f0f4fb',
      mutedForeground: '#52617b',
      code: '#f2f6ff',
    },
    {
      background: '#151b29',
      card: '#1d2639',
      sidebar: '#111725',
      primary: '#86a7ff',
      primaryForeground: '#192741',
      accent: '#293958',
      border: '#3a4862',
      muted: '#253047',
      message: '#293958',
      code: '#111929',
    }
  ),
  family(
    'kimi',
    'Kimi 风格',
    {
      background: '#fbfcfe',
      card: '#ffffff',
      sidebar: '#eef2f9',
      foreground: '#152033',
      primary: '#344b82',
      accent: '#e7edf7',
      border: '#dce2ed',
      muted: '#eff3f8',
      mutedForeground: '#52617a',
      message: '#e7edf7',
      code: '#f0f3f9',
    },
    {
      background: '#101827',
      card: '#192437',
      sidebar: '#0b1220',
      primary: '#a6c0ff',
      primaryForeground: '#13203c',
      accent: '#293855',
      border: '#364762',
      muted: '#1d2a40',
      message: '#263650',
      code: '#111b2c',
    }
  ),
  family(
    'zcode',
    'ZCode 风格',
    {
      background: '#fbfaff',
      card: '#ffffff',
      sidebar: '#f4f1f9',
      foreground: '#242138',
      primary: '#6541b7',
      accent: '#efe8fd',
      border: '#e0d9ec',
      muted: '#f3f0f8',
      mutedForeground: '#625b75',
      message: '#efeafa',
      code: '#f1edf8',
      syntaxKeyword: '#683bb4',
    },
    {
      background: '#171521',
      card: '#221f30',
      sidebar: '#12101c',
      primary: '#bca2ff',
      primaryForeground: '#22172f',
      accent: '#37304d',
      border: '#443c59',
      muted: '#2d263d',
      message: '#332a46',
      code: '#14121e',
      syntaxKeyword: '#cba6f7',
      syntaxString: '#88d9b5',
    }
  ),
]
export const classicThemes: Theme[] = [
  theme('tokyo-night', 'Tokyo Night', 'dark', {
    background: '#1a1b26',
    sidebar: '#16161e',
    card: '#24283b',
    primary: '#7aa2f7',
    primaryForeground: '#16161e',
    foreground: '#c0caf5',
    accent: '#292e42',
    border: '#3b4261',
    message: '#283457',
    syntaxKeyword: '#bb9af7',
    syntaxString: '#9ece6a',
  }),
  theme('dracula', 'Dracula', 'dark', {
    background: '#282a36',
    sidebar: '#21222c',
    card: '#343746',
    primary: '#bd93f9',
    primaryForeground: '#282a36',
    foreground: '#f8f8f2',
    accent: '#44475a',
    border: '#505469',
    message: '#3a3654',
    syntaxKeyword: '#ff79c6',
    syntaxString: '#f1fa8c',
  }),
  theme('catppuccin', 'Catppuccin Mocha', 'dark', {
    background: '#1e1e2e',
    sidebar: '#181825',
    card: '#313244',
    primary: '#cba6f7',
    primaryForeground: '#1e1e2e',
    foreground: '#cdd6f4',
    accent: '#45475a',
    border: '#45475a',
    message: '#31344d',
    syntaxKeyword: '#cba6f7',
    syntaxString: '#a6e3a1',
  }),
  theme('github-light', 'GitHub Light', 'light', {
    background: '#ffffff',
    sidebar: '#f6f8fa',
    primary: '#0969da',
    accent: '#ddf4ff',
    border: '#d0d7de',
    foreground: '#1f2328',
    message: '#ddf4ff',
    syntaxKeyword: '#cf222e',
    syntaxString: '#0a3069',
  }),
]
export const builtInThemes: Theme[] = [
  ...themeFamilies.flatMap((f) => [f.light, f.dark]),
  ...classicThemes,
]
export function resolveTheme(id: string, mode: ThemeMode, custom: readonly Theme[] = []): Theme {
  const family = themeFamilies.find((f) => f.id === id)
  return (
    family?.[mode] ??
    [...classicThemes, ...custom].find((t) => t.id === id) ??
    themeFamilies[0][mode]
  )
}
export function parseCustomTheme(value: unknown): Theme {
  const t = themeSchema.parse(value)
  if (
    builtInThemes.some((x) => x.id === t.id) ||
    themeFamilies.some((x) => x.id === t.id) ||
    t.id === 'system'
  )
    throw Error('自定义主题不能覆盖内置或 System')
  return t
}
export function cssVariables(theme: Theme) {
  return Object.fromEntries(
    tokenNames.map((name) => [
      '--' + name.replace(/[A-Z]/g, (char) => '-' + char.toLowerCase()),
      theme.tokens[name],
    ])
  )
}
