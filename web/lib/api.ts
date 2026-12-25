import type {CallMetric,UsageMetric,summarizeUsage} from '../../src/agent/metrics.ts'
import type {ContextChange} from '../../src/agent/context-snapshot.ts'
import type {Theme} from '../../src/preferences/theme.ts'
export type Approval={id:string;toolCallId:string;tool:string;input:unknown;decision?:boolean;key?:string;dynamic?:boolean}
export type Entry={role:string;text:string;input?:unknown;output?:unknown;callId?:string}
export type Usage={session:ReturnType<typeof summarizeUsage>;turn:ReturnType<typeof summarizeUsage>;calls:CallMetric[];compactions:(ContextChange&{id:number;createdAt:number})[]}
export type Session={id:string;history:Entry[];resumeTools?:Approval[];state:{status:string;id?:string;approvals?:Approval[]};usage:Usage}
export type Task={id:string;goal:string;status:string;plan?:{steps:string[]};progress:number;result?:string[];artifacts:string[];approvals:Approval[];pauseRequested:boolean;runId?:string}
export type Listing={sessions:{id:string;updated:number;title?:string}[];model:{id:string;provider:string};harness?:{preset:string;ids?:string[];commands?:string[];themes?:Theme[];ui?:{id:string;text:string}[]}}
export const path=(id:string)=>'/api/sessions/'+encodeURIComponent(id)
export async function api<T>(path:string,body?:unknown,signal?:AbortSignal):Promise<T>{
 const response=await fetch(path,{cache:'no-store',signal,...(body!==undefined?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{})})
 if(!response.ok)throw Error('操作失败（HTTP '+response.status+'），请检查当前状态')
 return await response.json() as T
}
const statusNames:Record<string,string>={idle:'就绪',running:'执行中',awaiting:'等待审批',paused:'已暂停',reconcile:'待人工核实',completed:'已完成',starting:'等待启动',failed:'失败',cancelled:'已取消',canceled:'已取消'}
export const statusName=(value:string)=>statusNames[value]??value
export const json=(value:unknown)=>JSON.stringify(value,null,2)??''
export type {UsageMetric}
