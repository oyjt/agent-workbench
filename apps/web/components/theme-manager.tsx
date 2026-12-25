import {useEffect,useMemo,useState,useRef} from 'react'
import {Palette,Download,Upload,Check} from 'lucide-react'
import {builtInThemes,parseCustomTheme,cssVariables,tokenNames,type Theme} from '@agent-workbench/protocol/theme'
import {Button} from './ui/button.tsx'
import {Dialog,DialogContent,DialogTitle,DialogDescription,DialogFooter} from './ui/dialog.tsx'

function savedCustom():Theme[]{try{const values:unknown=JSON.parse(localStorage.getItem('aw-custom-themes')??'[]');return Array.isArray(values)?values.flatMap(v=>{try{return [parseCustomTheme(v)]}catch{return []}}).slice(0,20):[]}catch{return []}}
function systemTheme(){return matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'}
const names:Record<string,string>={background:'背景',foreground:'正文',primary:'主色',primaryForeground:'主色前景',card:'卡片',accent:'强调',border:'边框',muted:'弱化背景',mutedForeground:'弱化文本',success:'成功',warning:'警告',error:'错误',sidebar:'侧栏',message:'消息',tool:'工具',code:'代码背景',codeForeground:'代码正文',diffAdd:'新增行',diffRemove:'删除行',syntaxKeyword:'语法关键字',syntaxString:'字符串',syntaxComment:'注释'}
export function ThemeManager({extensionThemes=[]}:{extensionThemes?:Theme[]}){
 const [custom,setCustom]=useState(savedCustom),[selected,setSelected]=useState(()=>localStorage.getItem('aw-theme')??'system'),[system,setSystem]=useState(systemTheme)
 const [open,setOpen]=useState(false),[preview,setPreview]=useState<string|null>(null),[draft,setDraft]=useState<Theme|null>(null),[error,setError]=useState('')
 const input=useRef<HTMLInputElement>(null)
 const themes=useMemo(()=>[...builtInThemes,...extensionThemes.filter(t=>!builtInThemes.some(b=>b.id===t.id)),...custom.filter(t=>!extensionThemes.some(e=>e.id===t.id))],[extensionThemes,custom])
 const resolve=(id:string)=>themes.find(t=>t.id===(id==='system'?system:id))??builtInThemes.find(t=>t.id===system)!
 const active=draft??resolve(preview??selected)
 useEffect(()=>{const media=matchMedia('(prefers-color-scheme: dark)');const listener=()=>setSystem(systemTheme());media.addEventListener('change',listener);return()=>media.removeEventListener('change',listener)},[])
 useEffect(()=>{const root=document.documentElement;for(const [name,value] of Object.entries(cssVariables(active)))root.style.setProperty(name,value);root.dataset.theme=active.id;root.classList.toggle('dark',active.mode==='dark');root.style.colorScheme=active.mode},[active])
 useEffect(()=>{localStorage.setItem('aw-theme',selected);localStorage.setItem('aw-custom-themes',JSON.stringify(custom))},[selected,custom])
 const close=(next:boolean)=>{setOpen(next);if(!next){setPreview(null);setDraft(null);setError('')}}
 const save=(theme:Theme)=>{try{const valid=parseCustomTheme(theme);if(extensionThemes.some(t=>t.id===valid.id))throw Error('主题与扩展主题 ID 冲突');setCustom(old=>[...old.filter(x=>x.id!==valid.id),valid].slice(-20));setSelected(valid.id);setDraft(null);setPreview(null);setError('')}catch(e){setError(e instanceof Error?e.message:'主题无效')}}
 const exportTheme=()=>{const exportable=builtInThemes.some(t=>t.id===active.id)||extensionThemes.some(t=>t.id===active.id)?{...active,id:'custom-'+active.id,name:active.name+' 副本'}:active;const data=JSON.stringify(exportable,null,2);const url=URL.createObjectURL(new Blob([data],{type:'application/json'}));const a=document.createElement('a');a.download=exportable.id+'.json';a.href=url;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)}
 return <><Button variant="ghost" size="sm" title="主题设置" aria-label="主题设置" onClick={()=>setOpen(true)}><Palette className="size-4"/><span className="hidden sm:inline">主题</span></Button>
 <Dialog open={open} onOpenChange={close}><DialogContent className="max-h-[85dvh] overflow-auto sm:max-w-3xl"><DialogTitle>主题设置</DialogTitle><DialogDescription>即时预览，不改变 Agent 会话或模型上下文。</DialogDescription>
 {error&&<p role="alert" className="rounded-lg bg-muted p-2 text-sm text-error">{error}</p>}
 <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
 <button className={'rounded-xl border p-3 text-left text-sm '+((preview??selected)==='system'?'border-primary':'')} onClick={()=>{setDraft(null);setPreview('system')}}><span className="font-semibold">System</span><span className="block text-xs text-muted-foreground">跟随系统</span></button>
 {themes.map(t=><button key={t.id} className={'rounded-xl border p-3 text-left text-sm '+((preview??selected)===t.id?'border-primary':'')} onClick={()=>{setDraft(null);setPreview(t.id)}}><div className="mb-2 flex gap-1">{['background','sidebar','primary','accent','success'].map(k=><span key={k} className="size-5 rounded border" style={{backgroundColor:t.tokens[k as keyof Theme['tokens']]}}/>)}</div><span className="font-medium">{t.name}</span>{selected===t.id&&<Check className="ml-1 inline size-3 text-primary"/>}</button>)}
 </div>
 <div className="flex flex-wrap gap-2"><input type="file" accept=".json,application/json" aria-label="导入主题文件" ref={input} className="hidden" onChange={async e=>{const file=e.target.files?.[0];if(file)try{if(file.size>64_000)throw Error('主题文件过大');const t=parseCustomTheme(JSON.parse(await file.text()));setDraft(t);setError('')}catch(err){setError(err instanceof Error?err.message:'主题文件无效')}e.target.value=''}}/><Button variant="outline" size="sm" onClick={()=>input.current?.click()}><Upload className="size-4"/>导入 JSON</Button><Button variant="outline" size="sm" onClick={exportTheme}><Download className="size-4"/>导出当前</Button><Button variant="outline" size="sm" onClick={()=>setDraft({...structuredClone(active),id:'custom-'+crypto.randomUUID().slice(0,8),name:'我的主题'})}>创建自定义主题</Button></div>
 {draft&&<section className="rounded-xl border p-3"><label className="block text-sm">主题名称<input aria-label="自定义主题名称" className="ml-2 rounded-md border bg-card px-2 py-1" value={draft.name} onChange={e=>setDraft({...draft,name:e.target.value})}/></label><div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">{tokenNames.map(name=><label className="flex items-center justify-between gap-2 text-xs" key={name}>{names[name]}<input aria-label={names[name]} type="color" className="h-7 w-10" value={draft.tokens[name]} onChange={e=>setDraft({...draft,tokens:{...draft.tokens,[name]:e.target.value}})}/></label>)}</div></section>}
 <DialogFooter><Button variant="outline" onClick={()=>close(false)}>取消预览</Button><Button onClick={()=>{if(draft){save(draft);return}if(preview)setSelected(preview);close(false)}}>{draft?'保存自定义主题':'应用主题'}</Button></DialogFooter></DialogContent></Dialog></>
}
