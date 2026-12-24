import {z} from 'zod'
export const tokenNames=['background','foreground','card','primary','primaryForeground','accent','border','muted','mutedForeground','success','warning','error','sidebar','message','tool','code','codeForeground','diffAdd','diffRemove','syntaxKeyword','syntaxString','syntaxComment'] as const
const color=z.string().regex(/^#[0-9a-fA-F]{6}$/)
const tokensSchema=z.strictObject(Object.fromEntries(tokenNames.map(t=>[t,color])) as Record<typeof tokenNames[number],typeof color>)
export const themeSchema=z.strictObject({id:z.string().regex(/^[a-z][a-z0-9-]{0,39}$/),name:z.string().trim().min(1).max(48),mode:z.enum(['light','dark']),tokens:tokensSchema})
export type Theme=z.infer<typeof themeSchema>
const light:Theme['tokens']={background:'#ffffff',foreground:'#20242d',card:'#ffffff',primary:'#263f87',primaryForeground:'#ffffff',accent:'#edf1fa',border:'#e0e4eb',muted:'#f4f6f9',mutedForeground:'#657184',success:'#16845b',warning:'#b67512',error:'#be3a48',sidebar:'#f6f7fa',message:'#eaf0fb',tool:'#f3f5f9',code:'#f2f4f8',codeForeground:'#242e3f',diffAdd:'#e4f5dc',diffRemove:'#fbe4e6',syntaxKeyword:'#7139ad',syntaxString:'#14714f',syntaxComment:'#687386'}
const dark:Theme['tokens']={background:'#14171d',foreground:'#e9edf4',card:'#1d222b',primary:'#8ba5ff',primaryForeground:'#151b2d',accent:'#29334a',border:'#353c4b',muted:'#242a35',mutedForeground:'#a4afc0',success:'#60d39b',warning:'#f5b85b',error:'#ff8898',sidebar:'#191d25',message:'#273249',tool:'#222934',code:'#171c26',codeForeground:'#e6eaf2',diffAdd:'#243e32',diffRemove:'#482b35',syntaxKeyword:'#c6a0ff',syntaxString:'#8ad7ad',syntaxComment:'#99a5ba'}
function theme(id:string,name:string,mode:'light'|'dark',overrides:Partial<Theme['tokens']>={}):Theme{return themeSchema.parse({id,name,mode,tokens:{...(mode==='light'?light:dark),...overrides}})}
export const builtInThemes:Theme[]=[
 theme('light','Light','light'),theme('dark','Dark','dark'),
 theme('tokyo-night','Tokyo Night','dark',{background:'#1a1b26',sidebar:'#16161e',card:'#24283b',primary:'#7aa2f7',primaryForeground:'#16161e',foreground:'#c0caf5',accent:'#292e42',border:'#3b4261',message:'#283457',syntaxKeyword:'#bb9af7',syntaxString:'#9ece6a'}),
 theme('dracula','Dracula','dark',{background:'#282a36',sidebar:'#21222c',card:'#343746',primary:'#bd93f9',primaryForeground:'#282a36',foreground:'#f8f8f2',accent:'#44475a',border:'#505469',message:'#3a3654',syntaxKeyword:'#ff79c6',syntaxString:'#f1fa8c'}),
 theme('catppuccin','Catppuccin Mocha','dark',{background:'#1e1e2e',sidebar:'#181825',card:'#313244',primary:'#cba6f7',primaryForeground:'#1e1e2e',foreground:'#cdd6f4',accent:'#45475a',border:'#45475a',message:'#31344d',syntaxKeyword:'#cba6f7',syntaxString:'#a6e3a1'}),
 theme('github-light','GitHub Light','light',{background:'#ffffff',sidebar:'#f6f8fa',primary:'#0969da',accent:'#ddf4ff',border:'#d0d7de',foreground:'#1f2328',message:'#ddf4ff',syntaxKeyword:'#cf222e',syntaxString:'#0a3069'}),
]
export function parseCustomTheme(value:unknown):Theme{const t=themeSchema.parse(value);if(builtInThemes.some(x=>x.id===t.id)||t.id==='system')throw Error('自定义主题不能覆盖内置或 System');return t}
export function cssVariables(theme:Theme){return Object.fromEntries(tokenNames.map(name=>['--'+name.replace(/[A-Z]/g,char=>'-'+char.toLowerCase()),theme.tokens[name]]))}
