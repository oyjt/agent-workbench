// 初期只保留会话和输入区域，无额外前端运行时依赖。
export const page = {
  html: `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Agent Workbench</title><link rel="stylesheet" href="/app.css"><script defer src="/app.js"></script></head><body><header>Agent Workbench <small id="session">本地 Agent</small></header><main><section id="messages" aria-live="polite"><h1>今天想做什么？</h1></section><div id="resume-bar" hidden><span id="status"></span> <button type="button" id="resume">恢复</button> <button type="button" id="abandon">放弃</button></div><section id="plan" hidden><b id="plan-title">任务进度</b><ol id="steps"></ol></section><form id="chat"><textarea id="input" required maxlength="32000" aria-label="消息" placeholder="输入你的任务……"></textarea><select id="mode" aria-label="执行模式"><option value="react">自主执行</option><option value="direct">直接回答</option><option value="plan-execute">规划执行</option></select><button id="send">发送</button><button type="button" id="stop" hidden>停止</button></form></main></body></html>`,
  css: `*{box-sizing:border-box}body{margin:0;background:#fafafa;color:#222;font:16px system-ui,sans-serif}header{padding:16px 24px;border-bottom:1px solid #ddd;background:white;font-weight:600}small{color:#777;margin-left:10px;font-weight:400}main{max-width:850px;margin:auto;padding:20px;display:flex;flex-direction:column;height:calc(100dvh - 58px)}section{flex:1;overflow:auto}h1{text-align:center;margin-top:20vh;font-weight:500}article{white-space:pre-wrap;overflow-wrap:anywhere;padding:14px;margin:10px 0;line-height:1.65}#plan{flex:0 1 auto;border:1px solid #ddd;padding:10px 16px;margin-bottom:8px;border-radius:12px;background:white;max-height:25vh;overflow:auto}#plan ol{margin:8px 0;padding-left:22px}#plan li{padding:2px}select{font:inherit;max-width:120px;border:1px solid #ddd;border-radius:8px;padding:8px;background:white}article.user{background:#eee;border-radius:18px;margin-left:15%}form{display:flex;gap:8px;border:1px solid #ddd;border-radius:20px;background:white;padding:12px;align-items:end}textarea{flex:1;min-width:0;border:0;resize:vertical;font:inherit;padding:8px;min-height:60px}button{border:0;background:#222;color:white;border-radius:12px;padding:12px 18px;cursor:pointer}button:disabled{opacity:.5}`,
  js: String.raw`
const form=document.querySelector('#chat'),input=document.querySelector('#input'),messages=document.querySelector('#messages'),send=document.querySelector('#send'),stop=document.querySelector('#stop');
const resume=document.querySelector('#resume'),abandon=document.querySelector('#abandon'),bar=document.querySelector('#resume-bar'),status=document.querySelector('#status');
const mode=document.querySelector('#mode'),plan=document.querySelector('#plan'),steps=document.querySelector('#steps');
let active, running=false;
function renderPlan(data){document.querySelector('#plan-title').textContent='任务进度';plan.hidden=!data;steps.replaceChildren();if(data)for(let i=0;i<data.steps.length;i++){const li=document.createElement('li');li.textContent=(i<data.index?'✓ ':i===data.index?'▶ ':'○ ')+data.steps[i];steps.append(li)}}
function add(text,role){const el=document.createElement('article');el.className=role;el.textContent=text;messages.append(el);messages.scrollTop=messages.scrollHeight;return el}
async function refresh(render=true){
  const res=await fetch('/api/state');if(!res.ok)throw Error('无法加载会话');
  const data=await res.json();document.querySelector('#session').textContent='会话：'+data.session;
  renderPlan(data.plan);if(data.workflow)document.querySelector('#plan-title').textContent='工作流：'+data.workflow;
  const selected=mode.value;for(const option of [...mode.options])if(option.value.startsWith('workflow:'))option.remove();
  for(const workflow of data.workflows||[]){const option=document.createElement('option');option.value='workflow:'+workflow.id;option.textContent='工作流：'+workflow.title;mode.append(option)}
  if([...mode.options].some(o=>o.value===selected))mode.value=selected;
  running=data.status==='running';bar.hidden=data.status==='idle';status.textContent=running?'任务正在运行':'存在未完成任务，恢复或放弃';
  resume.disabled=running;abandon.disabled=running;send.disabled=data.status!=='idle';
  if(render){messages.replaceChildren();for(const m of data.messages)add(m.text,m.role);if(!data.messages.length){const h=document.createElement('h1');h.textContent='今天想做什么？';messages.append(h)}}
}
stop.onclick=()=>active?.abort();
async function run(path,text){
  if(active)return;
  messages.querySelector('h1')?.remove();
  if(text){renderPlan(undefined);add(text,'user')}const reply=add('','assistant');
  active=new AbortController();send.disabled=true;resume.disabled=true;abandon.disabled=true;stop.hidden=false;
  let completed=false;
  try{
    const res=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(text?{input:text,...(mode.value.startsWith('workflow:')?{mode:'workflow',workflowId:mode.value.slice(9)}:{mode:mode.value})}:{}),signal:active.signal});
    if(!res.ok)throw Error('请求失败');
    const reader=res.body.pipeThrough(new TextDecoderStream()).getReader();let rest='';
    while(true){const {done,value}=await reader.read();if(done)break;rest+=value;const lines=rest.split('\n');rest=lines.pop();
      for(const line of lines){if(!line)continue;const event=JSON.parse(line);
        if(event.type==='text')reply.textContent+=event.text;
        if(event.type==='tool-start')reply.textContent+='\n[工具] '+event.tool+'\n';
        if(event.type==='tool-end')reply.textContent+=(event.ok?'[完成]':'[未执行或失败]')+'\n';
        if(event.type==='approval'){const allow=confirm('批准工具 '+event.request.tool+'？\n参数：'+JSON.stringify(event.request.input));await fetch('/api/approval',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:event.request.id,allow})});}
        if(event.type==='plan')renderPlan(event);
        if(event.type==='context')reply.textContent+='\n[上下文] 已省略 '+event.omittedTurns+' 个较早轮次，原历史保留。\n';
        if(event.type==='error')reply.textContent+='\n'+event.message;
        if(event.type==='done')completed=true;
      }messages.scrollTop=messages.scrollHeight;
    }
  }catch(e){reply.textContent+='\n'+(active.signal.aborted?'已停止，请等待检查点保存':'请求失败')}
  finally{active=undefined;stop.hidden=true;try{await refresh(completed)}catch{send.disabled=false}input.focus();}
}
form.onsubmit=e=>{e.preventDefault();if(active||!input.value.trim()||send.disabled)return;const text=input.value;input.value='';void run('/api/chat',text)};
resume.onclick=()=>void run('/api/resume');
abandon.onclick=async()=>{if(!confirm('放弃未完成任务？已执行的外部操作不会撤销。'))return;const res=await fetch('/api/abandon',{method:'POST'});if(res.ok)await refresh()};
refresh().catch(()=>{status.textContent='无法加载会话';bar.hidden=false;send.disabled=true});
setInterval(()=>{if(!active&&running)refresh().catch(()=>{})},2000);
`
}
