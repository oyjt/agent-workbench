import { DefaultChatTransport, readUIMessageStream, isToolUIPart, getToolName, type UIMessage } from 'ai/ui'

type Approval={id:string;toolCallId:string;tool:string;input:unknown;decision?:boolean;key?:string;dynamic?:boolean}
type Entry={role:string;text:string;input?:unknown;output?:unknown;callId?:string}
type Session={id:string;history:Entry[];resumeTools?:Approval[];state:{status:string;id?:string;approvals?:Approval[]}}
type Task={id:string;goal:string;status:string;plan?:{steps:string[]};progress:number;result?:string[];artifacts:string[];approvals:Approval[];pauseRequested:boolean;runId?:string}
const $=<T extends HTMLElement=HTMLElement>(id:string)=>document.getElementById(id) as T
const create=(tag:string,classes:string,text?:string)=>{const node=document.createElement(tag);node.className=classes;if(text!==undefined)node.textContent=text;return node}
const action=(label:string,fn:()=>void|Promise<void>,primary=false)=>{
  const button=create('button',(primary?'bg-zinc-900 text-white hover:bg-zinc-700':'bg-white border border-zinc-200 hover:bg-zinc-100')+' rounded-lg px-3 py-2 text-xs font-medium',label)
  button.addEventListener('click',async()=>{button.setAttribute('disabled','');try{await fn()}catch(error){notice(error instanceof Error?error.message:'操作失败')}finally{button.removeAttribute('disabled')}})
  return button
}
const json=(value:unknown)=>JSON.stringify(value,null,2)??''
const notice=(text:string)=>{$('notice').textContent=text;$('connection').textContent=text.length>20?'查看提示':text}
async function api<T>(path:string,body?:unknown):Promise<T>{
  const response=await fetch(path,{cache:'no-store',...(body!==undefined?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{})})
  if(!response.ok)throw Error('操作失败（HTTP '+response.status+'），请检查当前状态')
  return await response.json() as T
}
const path=(id:string)=>'/api/sessions/'+encodeURIComponent(id)
let current:Session|undefined,busy=false,taskMode=false
let taskRefresh=false
const statusNames:Record<string,string>={idle:'就绪',running:'执行中',awaiting:'等待审批',paused:'已暂停',reconcile:'待人工核实',completed:'已完成',starting:'等待启动',failed:'失败',cancelled:'已取消',canceled:'已取消'}
const statusName=(value:string)=>statusNames[value]??value
const scroll=()=>{const area=$('conversation');area.scrollTop=area.scrollHeight}
function entryNode(entry:Entry){
  if(entry.role==='tool'){
    const node=create('details','rounded-xl border border-zinc-200 bg-zinc-50 p-3 text-xs text-zinc-600')
    node.append(create('summary','cursor-pointer font-medium',entry.text))
    if(entry.input!==undefined||entry.output!==undefined)node.append(create('pre','mt-2 max-h-56 overflow-auto text-xs',json(entry.input??entry.output)))
    return node
  }
  const row=create('div',entry.role==='user'?'flex justify-end':'flex items-start gap-3')
  if(entry.role!=='user')row.append(create('span','grid size-8 shrink-0 place-items-center rounded-xl bg-zinc-900 text-xs font-semibold text-white','AW'))
  row.append(create('div',(entry.role==='user'?'max-w-[85%] rounded-3xl bg-zinc-100 px-4 py-3':'min-w-0 flex-1 py-1')+' whitespace-pre-wrap break-words text-sm leading-7',entry.text))
  return row
}
function renderHistory(){
  $('messages').replaceChildren(...(current?.history??[]).map(entryNode))
  $('welcome').classList.toggle('hidden',!!current?.history.length)
  scroll()
}
function renderApprovals(){
  const box=$('approval');box.replaceChildren()
  const s=current?.state
  if(!s||!current)return
  for(const a of s.approvals??[]){
    const card=create('div','rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm')
    card.append(create('p','font-medium text-amber-900','工具审批：'+a.tool),create('pre','my-2 max-h-32 overflow-auto text-xs text-amber-900',json(a.input)))
    const buttons=create('div','flex flex-wrap gap-2')
    if(a.decision===undefined){
      for(const allow of [true,false])buttons.append(action(allow?'批准':'拒绝',async()=>{
        const id=current!.id
        current=await api(path(id)+'/approval',{id:a.id,allow})
        renderApprovals()
        if(!current!.state.approvals?.some(a=>a.decision===undefined))await drive('resume')
      },allow))
    }else buttons.append(create('span','text-xs',a.decision?'已批准，等待继续':'已拒绝，等待继续'))
    card.append(buttons);box.append(card)
  }
  if(s.status!=='idle'){
    const row=create('div','flex flex-wrap items-center gap-2 rounded-xl border border-zinc-200 bg-white p-3 text-xs')
    row.append(create('span','mr-auto text-zinc-600',statusName(s.status)))
    if(s.status==='running')row.append(action('停止',async()=>{await api(path(current!.id)+'/stop',{});await reload()}))
    if(s.status==='paused'||s.status==='awaiting'&&!s.approvals?.some(a=>a.decision===undefined))row.append(action('恢复',()=>drive('resume'),true))
    if(s.status!=='running')row.append(action('放弃',async()=>{if(!confirm('放弃未完成请求？已完成的工具操作不会撤销。'))return;await api(path(current!.id)+'/abandon',{});await reload()}))
    box.append(row)
  }
  const disabled=busy||s.status!=='idle'
  $<HTMLButtonElement>('send').disabled=disabled
  $<HTMLTextAreaElement>('prompt').disabled=disabled
}
async function list(){
  const result=await api<{sessions:{id:string;updated:number;title?:string}[];model:{id:string;provider:string}}>('/api/sessions')
  $('model').textContent=result.model.provider+' / '+result.model.id
  $('sessions').replaceChildren(...result.sessions.map(s=>{
    const title=s.title||'会话 '+s.id.slice(0,8)
    const b=create('button','block w-full truncate rounded-lg px-3 py-2.5 text-left text-sm '+(current?.id===s.id&&!taskMode?'bg-zinc-200 font-medium':'hover:bg-zinc-200/60'),title)
    b.title=title;b.toggleAttribute("disabled",busy);b.addEventListener('click',()=>void select(s.id).catch(e=>notice(e.message)));return b
  }))
  return result.sessions
}
async function select(id:string){
  if(busy)return
  taskMode=false;$('task-view').classList.add('hidden');$('chat-view').classList.remove('hidden')
  current=await api(path(id));localStorage.setItem('aw-session',id)
  $('title').textContent='Agent Workbench'
  renderHistory();renderApprovals();await list();closeSidebar()
}
async function reload(){
  if(current){current=await api(path(current.id));renderHistory();renderApprovals();await list()}
}
async function newChat(){
  if(busy)return
  const session=await api<Session>('/api/sessions',{});await select(session.id)
}
function renderLive(message:UIMessage,node:HTMLElement){
  node.replaceChildren(...message.parts.flatMap(part=>{
    if(part.type==='text')return [entryNode({role:'assistant',text:part.text})]
    if(isToolUIPart(part)){
      const item:Entry={role:'tool',text:'工具 '+getToolName(part)+' · '+({'input-streaming':'准备中','input-available':'执行中','approval-requested':'等待审批','approval-responded':'审批已记录','output-available':'已完成','output-error':'失败','output-denied':'已拒绝'}[part.state]??part.state),input:part.input}
      if(part.state==='output-available')item.output=part.output
      return [entryNode(item)]
    }
    return []
  }))
  scroll()
}
function seedApproval(session:Session):UIMessage|undefined{
  const approvals=session.resumeTools??session.state.approvals??[]
  if(!approvals.length)return
  // SDK 流恢复可能先收到结果；提供 SDK UIMessage 中真实待批准工具，而非伪造模型历史。
  return {id:'resume-'+session.id,role:'assistant',parts:approvals.map(a=>({...(a.dynamic?{type:'dynamic-tool' as const,toolName:a.tool}:{type:('tool-'+a.tool) as `tool-${string}`}),toolCallId:a.toolCallId,state:'approval-responded',input:a.input,approval:{id:a.id,approved:a.decision===true}}))}
}
async function drive(mode:'send'|'resume',text=''){
  if(busy)return
  if(!current)await newChat()
  if(!current)return
  const session=current,id=session.id
  busy=true;$<HTMLButtonElement>('new-chat').disabled=true;$<HTMLButtonElement>('show-tasks').disabled=true
  $<HTMLTextAreaElement>('prompt').disabled=true;$<HTMLButtonElement>('send').disabled=true
  $('approval').replaceChildren(action('停止',async()=>{await api(path(id)+'/stop',{})}))
  $('welcome').classList.add('hidden')
  if(mode==='send')$('messages').append(entryNode({role:'user',text}))
  const live=create('div','space-y-4');$('messages').append(live);scroll()
  notice('正在运行…')
  const transport=new DefaultChatTransport({api:path(id)+'/chat',prepareSendMessagesRequest:()=>({body:mode==='send'?{action:mode,text}:{action:mode}})})
  try{
    const stream=await transport.sendMessages({chatId:id,messages:mode==='send'?[{id:crypto.randomUUID(),role:'user',parts:[{type:'text',text}]}]:[],trigger:'submit-message',messageId:undefined,abortSignal:undefined})
    for await(const message of readUIMessageStream({stream,message:mode==='resume'?seedApproval(session):undefined,onError:()=>notice('运行中断，正在同步权威会话状态')}))renderLive(message,live)
    notice('运行状态已同步')
  }catch{notice('传输中断或会话状态已变更，正在同步')}
  finally{
    busy=false;$<HTMLButtonElement>('new-chat').disabled=false;$<HTMLButtonElement>('show-tasks').disabled=false
    await reload().catch(()=>notice('无法读取会话，刷新后重试'))
  }
}
const form=$<HTMLFormElement>('composer'),prompt=$<HTMLTextAreaElement>('prompt')
form.addEventListener('submit',event=>{event.preventDefault();const text=prompt.value.trim();if(!text||busy)return;prompt.value='';void drive('send',text).catch(e=>notice(e.message))})
prompt.addEventListener('keydown',event=>{if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing){event.preventDefault();form.requestSubmit()}})
for(const b of document.querySelectorAll<HTMLButtonElement>('[data-prompt]'))b.addEventListener('click',()=>{prompt.value=b.dataset.prompt??'';prompt.focus()})
function closeSidebar(){$('sidebar').classList.add('hidden');$('sidebar').classList.remove('flex')}
$('open-sidebar').addEventListener('click',()=>{$('sidebar').classList.remove('hidden');$('sidebar').classList.add('flex')})
$('close-sidebar').addEventListener('click',closeSidebar)
$('new-chat').addEventListener('click',()=>void newChat().catch(e=>notice(e.message)))
$('show-tasks').addEventListener('click',()=>{if(busy)return;taskMode=true;$('chat-view').classList.add('hidden');$('task-view').classList.remove('hidden');closeSidebar();void list();void refreshTasks()})
async function taskAction(task:Task,endpoint:string,body:unknown={}){
  await api('/api/tasks/'+task.id+'/'+endpoint,body);await refreshTasks()
}
function taskCard(t:Task){
  const card=create('article','rounded-2xl border border-zinc-200 p-4')
  const head=create('div','flex flex-wrap items-center justify-between gap-2')
  head.append(create('h3','font-semibold break-all',t.goal),create('span','rounded-full bg-zinc-100 px-3 py-1 text-xs',statusName(t.status)))
  card.append(head)
  const steps=t.plan?.steps??[]
  card.append(create('p','my-2 text-xs text-zinc-500',steps.length?'进度 '+t.progress+' / '+steps.length:'等待计划'))
  for(const [i,step] of steps.entries())card.append(create('p','my-1 rounded-lg bg-zinc-50 px-3 py-2 text-sm',(i<t.progress?'✓ ':i===t.progress?'→ ':'○ ')+step))
  for(const result of t.result??[])card.append(create('p','my-2 whitespace-pre-wrap text-sm',result))
  for(const artifact of t.artifacts??[])card.append(create('pre','my-2 rounded-lg bg-emerald-50 p-3 text-xs','已记录产物：'+artifact))
  const controls=create('div','mt-3 flex flex-wrap gap-2')
  if(['running','starting'].includes(t.status)){
    for(const a of t.approvals??[]){
      if(a.tool==='pause')continue
      const box=create('div','mb-2 rounded-xl bg-amber-50 p-3 text-xs')
      box.append(create('p','font-medium','工具审批：'+a.tool),create('pre','my-2 max-h-40 overflow-auto',json(a.input)))
      if(a.decision===undefined)for(const allow of [true,false])box.append(action(allow?'批准':'拒绝',()=>taskAction(t,'approval',{key:a.key,allow}),allow))
      else box.append(create('p','text-amber-800','决定已保存，等待工作流消费'))
      card.append(box)
    }
    if(t.pauseRequested||t.approvals?.some(a=>a.tool==='pause'))controls.append(action('恢复任务',()=>taskAction(t,'resume'),true))
    else controls.append(action('请求暂停',()=>taskAction(t,'pause')))
    if(t.runId)controls.append(action('取消任务',()=>{if(confirm('取消此任务？已产生的结果不会撤销。'))return taskAction(t,'cancel')}))
  }
  if(t.status==='failed'&&!t.artifacts.length)controls.append(action('重试任务',()=>taskAction(t,'retry'),true))
  card.append(controls);return card
}
async function refreshTasks(){
  if(taskRefresh)return
  taskRefresh=true
  try{const tasks=await api<Task[]>('/api/tasks');$('tasks').replaceChildren(...tasks.map(taskCard));if(!tasks.length)$('tasks').append(create('p','py-10 text-center text-sm text-zinc-500','还没有任务'))}
  catch{$('tasks').textContent='暂时无法加载任务，请稍后重试'}
  finally{taskRefresh=false}
}
$<HTMLFormElement>('task-form').addEventListener('submit',async e=>{
  e.preventDefault()
  const input=$<HTMLInputElement>('goal'),goal=input.value.trim();if(!goal)return
  const button=$('task-form').querySelector('button')!;button.disabled=true
  try{await api('/api/tasks',{goal});input.value='';await refreshTasks()}catch{ $('tasks').textContent='任务创建失败，请检查模型配置' }finally{button.disabled=false}
})
setInterval(()=>{if(taskMode)void refreshTasks();else if(!busy&&current&&current.state.status==='running')void reload().catch(()=>{})},2000)
void (async()=>{try{const sessions=await list(),last=localStorage.getItem('aw-session');if(last&&sessions.some(s=>s.id===last))await select(last);else if(sessions.length)await select(sessions[0].id);else await newChat()}catch{notice('连接失败，请检查本地服务配置')}})()
