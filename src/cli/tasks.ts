const [action,id,key,decision]=process.argv.slice(2)
const help='pnpm task start "目标" | list | status ID | approve ID KEY yes/no | pause ID | resume ID | cancel ID | retry ID\n先启动 pnpm serve，使用相同 AGENT_PORT。'
async function main(){
  const port=Number(process.env.AGENT_PORT||'3210')
  if(!Number.isInteger(port)||port<1024||port>65535)throw Error('AGENT_PORT 无效')
  let path='/api/tasks',body:unknown
  if(action==='start'&&id)body={goal:id}
  else if(action==='list'){}
  else if(action==='status'&&id)path+='/'+encodeURIComponent(id)
  else if(action==='approve'&&id&&key&&['yes','no'].includes(decision)){path+='/'+encodeURIComponent(id)+'/approval';body={key,allow:decision==='yes'}}
  else if(id&&['pause','resume','cancel','retry'].includes(action)){path+='/'+encodeURIComponent(id)+'/'+action;body={}}
  else{console.log(help);return}
  const response=await fetch('http://127.0.0.1:'+port+path,body===undefined?{}:{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})
  if(!response.ok)throw Error('请求失败：HTTP '+response.status)
  console.log(JSON.stringify(await response.json(),null,2))
}
main().catch(()=>{console.error('任务操作失败。请确认 pnpm serve 已启动，任务 ID 正确，且当前状态允许该操作。');process.exitCode=1})
