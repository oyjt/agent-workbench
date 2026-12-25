import { createRoot } from 'react-dom/client'
import {useEffect,useRef,useState,useCallback} from 'react'
import { DefaultChatTransport,readUIMessageStream,isToolUIPart,getToolName,type UIMessage } from 'ai/ui'
import {MessageSquarePlus,PanelLeft,PanelLeftClose,ArrowUp,Activity,BrainCircuit,Square,ShieldAlert} from 'lucide-react'
import {Button} from './components/ui/button.tsx'
import {ThemeManager} from './components/theme-manager.tsx'
import {UsagePanel} from './components/usage-panel.tsx'
import {Task,TaskTrigger,TaskContent,TaskItem} from './components/ai-elements/task.tsx'
import {CodeOutput} from './components/code-output.tsx'
import type {RunSummary,JobSummary} from '@agent-workbench/protocol/run'
import {api,path,statusName,type Session,type Entry,type Listing,type Usage} from './lib/api.ts'

function HistoryEntry({entry}:{entry:Entry}){
 if(entry.role==='tool'||entry.role==='context')return <details className="rounded-xl border bg-tool px-4 py-3 text-xs text-muted-foreground"><summary className="cursor-pointer font-medium text-foreground">{entry.role==='context'?'运行上下文增量':entry.text}</summary><div className="mt-2 space-y-2">{entry.role==='context'?<CodeOutput value={entry.text}/>:<>{entry.input!==undefined&&<CodeOutput title="输入" value={entry.input}/>}{entry.output!==undefined&&<CodeOutput title="输出" value={entry.output}/>}</>}</div></details>
 return <div className={entry.role==='user'?'flex justify-end':'flex items-start gap-3'}>
 {entry.role!=='user'&&<span className="grid size-8 shrink-0 place-items-center rounded-xl bg-primary text-primary-foreground"><BrainCircuit size={17}/></span>}
 <div className={(entry.role==='user'?'max-w-[85%] rounded-2xl bg-message px-4 py-3':'min-w-0 flex-1 py-1')+' whitespace-pre-wrap break-words text-sm leading-7'}>{entry.text}</div></div>
}
function liveEntries(message:UIMessage):Entry[]{
 return message.parts.flatMap(part=>{
  if(part.type==='text')return [{role:'assistant',text:part.text}]
  if(isToolUIPart(part)){
   const item:Entry={role:'tool',text:'工具 '+getToolName(part)+' · '+({'input-streaming':'准备中','input-available':'执行中','approval-requested':'等待审批','approval-responded':'审批已记录','output-available':'已完成','output-error':'失败','output-denied':'已拒绝'}[part.state]??part.state),input:part.input}
   if(part.state==='output-available')item.output=part.output
   return [item]
  }
  return []
 })
}
function seedApproval(session:Session):UIMessage|undefined{
 const approvals=session.resumeTools??session.state.approvals??[]
 if(!approvals.length)return
 return {id:'resume-'+session.id,role:'assistant',parts:approvals.map(a=>({...(a.dynamic?{type:'dynamic-tool' as const,toolName:a.tool}:{type:('tool-'+a.tool) as `tool-${string}`}),toolCallId:a.toolCallId,state:'approval-responded',input:a.input,approval:{id:a.id,approved:a.decision===true}}))}
}
function App(){
 const [listing,setListing]=useState<Listing|null>(null),[current,setCurrent]=useState<Session|null>(null),[busy,setBusy]=useState(false),[live,setLive]=useState<UIMessage|null>(null),[userText,setUserText]=useState(''),[prompt,setPrompt]=useState(''),[notice,setNotice]=useState('重要工具操作需要确认；请核实 Agent 的输出。'),[sidebar,setSidebar]=useState(false),[usagePanel,setUsagePanel]=useState(false),[usage,setUsage]=useState<Usage|undefined>(undefined),[approvalBusy,setApprovalBusy]=useState(false),[chosenProfile,setChosenProfile]=useState('')
 const profileChoice=useRef<string>(''),busyRef=useRef(false),currentRef=useRef<Session|null>(null),conversation=useRef<HTMLDivElement>(null),promptRef=useRef<HTMLTextAreaElement>(null)
 const update=useCallback((value:Session)=>{currentRef.current=value;setCurrent(value);setUsage(value.usage);localStorage.setItem('aw-session',value.id)},[])
 const list=useCallback(async()=>{const result=await api<Listing>('/api/sessions');setListing(result);if(!profileChoice.current&&result.defaultProfile){profileChoice.current=result.defaultProfile;setChosenProfile(result.defaultProfile)}return result},[])
 const fail=(error:unknown)=>setNotice(error instanceof Error?error.message:'操作失败，请检查本地服务')
 const select=useCallback(async(id:string)=>{if(busyRef.current)return;const s=await api<Session>(path(id));update(s);setLive(null);setUserText('');setSidebar(false);await list()},[list,update])
 const newChat=useCallback(async()=>{if(busyRef.current)return;const result=await api<Session>('/api/sessions',profileChoice.current?{profile:profileChoice.current}:{});await select(result.id);return result},[select])
 const reload=useCallback(async(id=currentRef.current?.id,settleStream=false)=>{
  if(!id)return
  const value=await api<Session>(path(id))
  if(currentRef.current?.id===id||!currentRef.current){
   // 权威历史与临时流式消息在同一个 React 更新批次交接，不能等待异步列表刷新后才清除。
   if(settleStream){setLive(null);setUserText('')}
   update(value)
  }
  await list()
 },[list,update])
 useEffect(()=>{let closed=false;void (async()=>{try{const result=await list();if(closed)return;const last=localStorage.getItem('aw-session');if(last&&result.sessions.some(s=>s.id===last))await select(last);else if(result.sessions.length)await select(result.sessions[0].id);else await newChat();setNotice('本地工作台已连接')}catch{if(!closed)setNotice('连接失败，请检查本地服务配置')}})();return()=>{closed=true}},[list,select,newChat])
 useEffect(()=>{const el=conversation.current;if(el)el.scrollTop=el.scrollHeight},[live,current,userText])
 useEffect(()=>{
  if(!current)return
  const id=current.id
  const timer=setInterval(()=>{if(busyRef.current){void api<RunSummary[]>(path(id)+'/runs').then(runs=>{if(currentRef.current?.id===id&&busyRef.current){const next={...currentRef.current,runs,plan:runs[0]?.plan??[]};currentRef.current=next;setCurrent(next)}}).catch(()=>{});if(usagePanel)void api<Usage>(path(id)+'/usage').then(v=>{if(currentRef.current?.id===id)setUsage(v)}).catch(()=>{})}else if(currentRef.current?.state.status==='running')void reload(id).catch(()=>{});if(currentRef.current?.jobs?.some(j=>j.status==='running'))void api<JobSummary[]>(path(id)+'/jobs').then(jobs=>{if(currentRef.current?.id===id){const next={...currentRef.current,jobs};currentRef.current=next;setCurrent(next)}}).catch(()=>{})},1800)
  return()=>clearInterval(timer)
 },[current?.id,reload,usagePanel])
 async function drive(mode:'send'|'resume',text='',sessionOverride?:Session){
  if(busyRef.current)return
  let session=sessionOverride??currentRef.current
  if(!session){session=(await newChat())??currentRef.current}
  if(!session)return
  const id=session.id
  busyRef.current=true;setBusy(true);setLive(null);setUserText(mode==='send'?text:'');setNotice('正在运行…')
  const transport=new DefaultChatTransport({api:path(id)+'/chat',prepareSendMessagesRequest:()=>({body:mode==='send'?{action:mode,text}:{action:mode}})})
  try{
   const stream=await transport.sendMessages({chatId:id,messages:mode==='send'?[{id:crypto.randomUUID(),role:'user',parts:[{type:'text',text}]}]:[],trigger:'submit-message',messageId:undefined,abortSignal:undefined})
   for await(const message of readUIMessageStream({stream,message:mode==='resume'?seedApproval(session):undefined,onError:()=>setNotice('运行中断，正在同步权威会话状态')}))setLive(structuredClone(message))
   setNotice('运行状态已同步')
  }catch{setNotice('传输中断或会话状态已变更，正在同步')}
  finally{try{await reload(id,true)}catch{setNotice('无法读取会话，刷新后重试')}busyRef.current=false;setBusy(false)}
 }
 async function approve(id:string,allow:boolean){
  const session=currentRef.current;if(!session||approvalBusy||busyRef.current)return
  setApprovalBusy(true)
  try{
   const next=await api<Session>(path(session.id)+'/approval',{id,allow});update(next)
   if(!next.state.approvals?.some(a=>a.decision===undefined))await drive('resume','',next)
  }catch(error){fail(error)}finally{setApprovalBusy(false)}
 }
 async function control(action:'stop'|'abandon'){
  const s=currentRef.current;if(!s)return
  try{if(action==='abandon'&&!confirm('放弃未完成请求？已完成的外部工具操作不会撤销。'))return
   const next=await api<Session>(path(s.id)+'/'+action,{});if(!busyRef.current)update(next)
  }catch(error){fail(error)}
 }
 async function cancelJob(id:string){
  const session=currentRef.current;if(!session||!confirm('停止该后台命令？已发生的副作用不会撤销。'))return
  try{await api<Session>(path(session.id)+'/jobs/'+id+'/cancel',{});await reload(session.id)}catch(error){fail(error)}
 }
 const disabled=busy||!current||current.state.status!=='idle'
 const submit=()=>{const text=prompt.trim();if(!text||disabled)return;setPrompt('');void drive('send',text).catch(fail)}
 return <div className="flex h-dvh overflow-hidden bg-background text-foreground">
 <aside id="sidebar" className={(sidebar?'flex':'hidden')+' fixed inset-y-0 left-0 z-30 w-64 shrink-0 flex-col border-r bg-sidebar px-3 py-4 md:static md:flex'}>
 <div className="mb-5 flex items-center justify-between px-2"><div className="flex items-center gap-2 font-semibold"><span className="grid size-9 place-items-center rounded-xl bg-primary text-primary-foreground"><BrainCircuit size={19}/></span>Workbench</div><Button id="close-sidebar" variant="ghost" size="icon-sm" aria-label="关闭侧栏" className="md:hidden" onClick={()=>setSidebar(false)}><PanelLeftClose size={17}/></Button></div>
  {listing?.profiles&&listing.profiles.length>1&&<label className="mb-2 block text-xs text-muted-foreground">新会话模型<select aria-label="新会话模型" className="mt-1 w-full rounded-lg border bg-card p-2 text-xs text-foreground" value={chosenProfile} disabled={busy} onChange={e=>{profileChoice.current=e.target.value;setChosenProfile(e.target.value)}}>{listing.profiles.map(p=><option key={p.id} value={p.id} disabled={!p.available}>{p.label}{p.available?'':'（缺少凭据）'}</option>)}</select></label>}
 <Button id="new-chat" variant="outline" className="mb-2 h-11 justify-start gap-2 bg-card" disabled={busy} onClick={()=>void newChat().catch(fail)}><MessageSquarePlus size={17}/>新对话</Button>
 <p className="mb-2 px-3 text-xs font-medium text-muted-foreground">历史会话</p><nav id="sessions" aria-label="历史会话" className="min-h-0 flex-1 space-y-1 overflow-y-auto">{listing?.sessions.map(s=><button className={'block w-full truncate rounded-lg px-3 py-2.5 text-left text-sm '+(current?.id===s.id?'bg-accent font-medium':'hover:bg-accent/60')} key={s.id} disabled={busy} title={s.title} onClick={()=>void select(s.id).catch(fail)}>{s.compatible===false?'[只读] ':''}{s.title||'会话 '+s.id.slice(0,8)}</button>)}</nav>
 {Boolean(listing?.harness?.ui?.length)&&<div className="mt-2 space-y-1 text-xs">{listing!.harness!.ui!.map(u=><div key={u.id} className="rounded-md border bg-card p-2">{u.text}</div>)}</div>}
 <div className="mt-4 border-t px-3 pt-4 text-xs leading-relaxed text-muted-foreground"><span className="mr-1 inline-block size-2 rounded-full bg-success"/>本地工作台 · SQLite<br/>模型凭据保留在服务端</div></aside>
 <main className="flex min-w-0 flex-1 flex-col">
 <header className="flex h-16 shrink-0 items-center justify-between gap-3 border-b bg-card px-3 md:px-6"><div className="flex min-w-0 items-center gap-2"><Button id="open-sidebar" size="icon-sm" variant="ghost" aria-label="打开侧栏" className="md:hidden" onClick={()=>setSidebar(true)}><PanelLeft size={17}/></Button><div className="min-w-0"><h1 id="title" className="truncate text-sm font-semibold">Agent Workbench</h1><p id="model" className="truncate text-xs text-muted-foreground">{current?.model?current.model.provider+' / '+current.model.model:listing?listing.model.provider+' / '+listing.model.id:'连接本地模型…'}{listing?.harness?.preset?' · '+listing.harness.preset:''}{listing?.harness?.workspace?' · '+listing.harness.workspace.mode:''}</p>{listing?.harness?.workspace&&<p className="truncate text-[11px] text-muted-foreground" title={listing.harness.workspace.root}>{listing.harness.workspace.root}</p>}</div></div>
 <div className="flex shrink-0 items-center gap-1"><span id="connection" className="hidden rounded-full bg-muted px-2 py-1 text-[11px] text-success sm:inline-flex"><span className="mr-1">●</span>{busy?'运行中':'本地'}</span><ThemeManager extensionThemes={listing?.harness?.themes}/><Button aria-label="Token 用量" title="Token 用量" size="sm" variant={usagePanel?'secondary':'ghost'} onClick={()=>setUsagePanel(v=>!v)}><Activity size={16}/><span className="hidden sm:inline">用量</span></Button></div></header>
 <div className="relative flex min-h-0 flex-1">
 <section id="chat-view" className="flex min-w-0 flex-1 flex-col">
 <div id="conversation" ref={conversation} role="log" aria-live="polite" className="min-h-0 flex-1 overflow-y-auto px-4 py-6">
 {!current?.history.length&&!busy&&!userText?<div id="welcome" className="mx-auto mt-[12vh] max-w-xl text-center"><div className="mx-auto mb-5 grid size-14 place-items-center rounded-2xl bg-primary text-primary-foreground"><BrainCircuit size={29}/></div><div className="text-[11px] font-semibold tracking-widest text-primary">YOUR LOCAL AGENT</div><h2 className="mt-2 text-3xl font-semibold tracking-tight md:text-4xl">今天想完成什么？</h2><p className="mt-3 text-sm leading-6 text-muted-foreground">与多模型 Agent 对话，按需调用工具，按实际进展跟踪任务计划。</p><div className="mt-7 grid gap-3 sm:grid-cols-2">{[['分析需求','整理目标、约束和验收标准','分析当前任务需求并给出可执行计划'],['制定学习计划','拆解目标和行动步骤','帮我制定一个学习 TypeScript 的计划']].map(([title,description,text])=><button key={title} className="rounded-2xl border bg-card p-4 text-left text-sm hover:border-primary" onClick={()=>{setPrompt(text);promptRef.current?.focus()}}><span className="block font-medium">{title}</span><span className="mt-1 block text-xs text-muted-foreground">{description}</span></button>)}</div></div>:null}
 {current?.runs?.[0]?.children?.length?<div className="mx-auto mb-3 max-w-3xl rounded-xl border bg-card p-3"><h2 className="text-sm font-medium">子 Agent（只读）</h2>{current.runs[0].children.map(child=><button key={child.session} type="button" disabled={busy} onClick={()=>void select(child.session)} className="mt-1 block text-xs underline">{child.session.slice(0,8)} · {child.status}</button>)}</div>:null}
 {current?.jobs?.length?<div className="mx-auto mb-3 max-w-3xl rounded-xl border bg-card p-3"><h2 className="text-sm font-medium">后台任务</h2>{current.jobs.slice(0,10).map(job=><details key={job.id} className="mt-2 text-xs"><summary>{job.name} · {job.status}</summary>{job.output!=null&&<pre className="max-h-48 overflow-auto whitespace-pre-wrap">{JSON.stringify(job.output,null,2)}</pre>}{job.status==='running'&&!current.readOnly&&<Button size="sm" variant="outline" onClick={()=>void cancelJob(job.id)}>停止命令</Button>}</details>)}</div>:null}
 {current?.plan?.length?<div className="mx-auto mb-4 max-w-3xl rounded-xl border bg-card p-3" aria-label="当前执行计划"><Task><TaskTrigger title="当前执行计划"><button type="button" className="text-sm font-medium">执行计划 · {current.plan.filter(i=>i.status==='succeeded').length}/{current.plan.length}</button></TaskTrigger><TaskContent>{current.plan.map(i=><TaskItem key={i.id}><span className="mr-2 text-xs text-muted-foreground">{i.status}</span>{i.title}</TaskItem>)}</TaskContent></Task></div>:null}
 <div id="messages" className="mx-auto max-w-3xl space-y-5">{current?.history.map((e,i)=><HistoryEntry entry={e} key={i}/>)}{userText&&<HistoryEntry entry={{role:'user',text:userText}}/>}{live&&liveEntries(live).map((e,i)=><HistoryEntry entry={e} key={'live-'+i}/>)}{busy&&!live&&<div className="flex items-center gap-2 text-xs text-muted-foreground"><span className="size-2 animate-pulse rounded-full bg-primary"/>正在接收模型响应</div>}</div></div>
 <div className="shrink-0 px-4 pb-[max(1rem,env(safe-area-inset-bottom))]"><div id="approval" className="mx-auto mb-2 max-w-3xl space-y-2">
 {!busy&&current?.state.approvals?.map(a=><div className="rounded-xl border border-warning/60 bg-card p-3" key={a.id}><p className="mb-2 flex items-center gap-2 text-sm font-medium text-warning"><ShieldAlert size={16}/>工具审批：{a.tool}</p><CodeOutput value={a.input}/>{a.decision===undefined?<div className="mt-2 flex gap-2"><Button size="sm" disabled={approvalBusy} onClick={()=>void approve(a.id,true)}>批准</Button><Button variant="outline" size="sm" disabled={approvalBusy} onClick={()=>void approve(a.id,false)}>拒绝</Button></div>:<p className="mt-2 text-xs">决定已记录，等待继续</p>}</div>)}
 {current?.readOnly&&<div className="rounded-xl border bg-card p-2 text-xs text-muted-foreground">历史会话的运行配置已变化，仅查看；请新建会话继续。</div>}
 {(busy||current&&!current.readOnly&&current.state.status!=='idle')&&<div className="flex items-center gap-2 rounded-xl border bg-card p-2 text-xs"><span className="mr-auto text-muted-foreground">{busy?'执行中':statusName(current!.state.status)}</span>{(busy||current?.state.status==='running')?<Button size="sm" variant="outline" onClick={()=>void control('stop')}><Square size={13}/>停止</Button>:<>{(current?.state.status==='paused'||current?.state.status==='awaiting'&&!current.state.approvals?.some(a=>a.decision===undefined))&&<Button size="sm" onClick={()=>void drive('resume')}>恢复</Button>}<Button size="sm" variant="outline" onClick={()=>void control('abandon')}>放弃</Button></>}</div>}
 </div><form id="composer" className="mx-auto max-w-3xl rounded-3xl border bg-card p-3 shadow-sm focus-within:border-ring" onSubmit={e=>{e.preventDefault();submit()}}><label className="sr-only" htmlFor="prompt">输入消息</label><textarea id="prompt" ref={promptRef} rows={2} maxLength={32000} disabled={disabled} placeholder="给 Agent Workbench 发送消息" className="block max-h-36 w-full resize-none bg-transparent px-2 py-1 text-sm outline-none focus-visible:outline-none" value={prompt} onChange={e=>setPrompt(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();submit()}}}/>
 <div className="flex items-center justify-between px-1"><span className="text-xs text-muted-foreground">Enter 发送 · Shift+Enter 换行</span><Button id="send" size="icon" type="submit" className="rounded-full" aria-label="发送消息" disabled={disabled||!prompt.trim()}><ArrowUp size={19}/></Button></div></form><p id="notice" role="status" className="mx-auto mt-2 min-h-5 max-w-3xl text-center text-xs text-muted-foreground">{notice}</p></div>
 </section>
 {usagePanel&&<aside aria-label="用量面板" className="absolute inset-y-0 right-0 z-20 w-[min(100vw,340px)] border-l bg-card shadow-md lg:static lg:w-80 lg:shrink-0 lg:shadow-none"><div className="absolute right-2 top-2"><Button variant="ghost" size="icon-sm" aria-label="关闭用量" onClick={()=>setUsagePanel(false)}>×</Button></div><UsagePanel usage={usage} disabled={disabled} onCompact={async()=>{if(!currentRef.current)return;try{const result=await api<Session&{change:unknown}>(path(currentRef.current.id)+'/compact',{});update(result);setNotice(result.change?'上下文压缩成功，原始历史保留':'暂无可安全压缩的历史')}catch(e){fail(e)}}}/></aside>}
 </div></main></div>
}
createRoot(document.getElementById('root')!).render(<App/>)
