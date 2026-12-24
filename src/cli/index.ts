import { createInterface } from 'node:readline'
import { stdin, stdout } from 'node:process'
import { parseArgs } from 'node:util'
import type { ModelMessage, ToolApprovalResponse } from 'ai'
import { loadConfig } from '../config/index.ts'
import { createModel } from '../providers/index.ts'
import { createAgent } from '../agent/index.ts'
import { openEnvironment } from '../agent/environment.ts'

const help = 'Agent Workbench\n用法：pnpm chat [--prompt "问题"]\n交互命令：/exit 退出 · /new 清空本次内存会话'
type Decision = (request:{tool:string;input:unknown},signal:AbortSignal)=>Promise<boolean>

async function main() {
  const { values } = parseArgs({ options: { prompt: { type: 'string' }, help: { type: 'boolean', short: 'h' } } })
  if (values.help) { console.log(help); return }
  const config = loadConfig()
  const environment = await openEnvironment()
  const agent = createAgent(createModel(config),environment.tools,{policy:environment.policy})
  let history: ModelMessage[] = []
  let active: AbortController | undefined

  async function run(input: string, ask?:Decision) {
    if (!input.trim() || input.length > 32_000) {
      console.error('请输入 1–32000 字符的消息')
      return false
    }
    active = new AbortController()
    const signal=AbortSignal.any([active.signal,AbortSignal.timeout(180_000)])
    const messages: ModelMessage[] = [...history, { role: 'user', content: input }]
    stdout.write('助手：')
    try {
      let approvalCount=0
      const handled=new Set<string>()
      // ToolLoopAgent 自身管理模型与工具循环。只在官方人工审批挂起时恢复 SDK。
      for(let round=0;round<9;round++){
        signal.throwIfAborted()
        const result = await agent.stream({ messages, abortSignal: signal, experimental_sandbox:environment.sandbox })
        const requests:{id:string;tool:string;input:unknown}[]=[]
        for await (const part of result.stream) {
          if (part.type === 'text-delta') stdout.write(part.text.replaceAll('\x1b',''))
          if (part.type === 'tool-call') stdout.write('\n[工具] ' + part.toolName + '\n')
          if (part.type === 'tool-result') stdout.write('[结果] ' + (JSON.stringify(part.output)??'').slice(0,8000) + '\n')
          if (part.type === 'tool-error' || part.type === 'tool-output-denied') stdout.write('[工具未成功]\n')
          if (part.type === 'tool-approval-request'&&!part.isAutomatic) requests.push({id:part.approvalId,tool:part.toolCall.toolName,input:part.toolCall.input})
          if (part.type === 'error' || part.type === 'abort') throw Error('运行中断')
        }
        signal.throwIfAborted()
        messages.push(...await result.responseMessages)
        if(!requests.length){
          if(await result.finishReason!=='stop')throw Error('模型未正常结束')
          history=messages
          stdout.write('\n');return true
        }
        if(approvalCount+requests.length>8||round===8)throw Error('审批预算耗尽')
        const approvals:ToolApprovalResponse[]=[]
        for(const request of requests){
          if(handled.has(request.id))throw Error('审批请求重复')
          handled.add(request.id);approvalCount++
          const approved=ask?await ask(request,signal):false
          signal.throwIfAborted()
          approvals.push({type:'tool-approval-response',approvalId:request.id,approved,reason:approved?'用户批准':'用户拒绝或非交互模式'})
        }
        messages.push({role:'tool',content:approvals})
      }
      throw Error('审批预算耗尽')
    } catch {
      stdout.write(signal.aborted ? '\n已取消或超时。\n' : '\n请求未完成，请检查模型配置、服务状态或执行预算；已执行的外部调用不会自动重试。\n')
      return false
    } finally { active = undefined }
  }

  try{
    if(environment.fileCount!==undefined)console.log('虚拟沙箱已启用，已复制 '+environment.fileCount+' 个文本文件；不回写宿主。')
    if (values.prompt !== undefined) {
      const abort = () => active?.abort()
      process.once('SIGINT', abort)
      try { if (!await run(values.prompt)) process.exitCode = 1 }
      finally { process.removeListener('SIGINT', abort) }
      return
    }
    const rl = createInterface({ input: stdin, output: stdout, terminal: stdin.isTTY })
    const iterator=rl[Symbol.asyncIterator]()
    rl.on('SIGINT', () => active ? active.abort() : rl.close())
    const ask:Decision=async(request,signal)=>{
      if(!stdin.isTTY||signal.aborted)return false
      stdout.write('\n批准工具 '+request.tool+'？参数：'+JSON.stringify(request.input)+' [y/N] ')
      const abort=()=>rl.close()
      const timer=setTimeout(()=>{active?.abort();rl.close()},60_000)
      signal.addEventListener('abort',abort,{once:true})
      try{
        const next=await iterator.next()
        return !next.done&&next.value.trim().toLowerCase()==='y'&&!signal.aborted
      }finally{clearTimeout(timer);signal.removeEventListener('abort',abort)}
    }
    console.log(`Agent Workbench · ${config.provider}/${config.model}\n${help.split('\n').at(-1)}`)
    try {
      while(true){
        stdout.write('你：')
        const next=await iterator.next()
        if(next.done)break
        const input=next.value
        if (input.trim() === '/exit') break
        if (input.trim() === '/new') { history = []; console.log('已清空本次内存会话。') }
        else if (input.trim()) await run(input,ask)
      }
    } finally { rl.close() }
  }finally{await environment.close()}
}

main().catch(error => {
  console.error(error instanceof Error && error.message.startsWith('配置无效：') ? error.message : '启动失败，请检查 .env、执行环境配置或命令参数（pnpm chat --help）。')
  process.exitCode = 1
})
