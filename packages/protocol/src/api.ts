import type {CallMetric,summarizeUsage} from './usage.ts'
import type {ContextChange} from './context.ts'
import type {Theme} from './theme.ts'
export type Approval={id:string;toolCallId:string;tool:string;input:unknown;decision?:boolean;key?:string;dynamic?:boolean}
export type Entry={role:string;text:string;input?:unknown;output?:unknown;callId?:string}
export type Usage={session:ReturnType<typeof summarizeUsage>;turn:ReturnType<typeof summarizeUsage>;calls:CallMetric[];compactions:(ContextChange&{id:number;createdAt:number})[]}
export type Session={id:string;history:Entry[];resumeTools?:Approval[];state:{status:string;id?:string;approvals?:Approval[]};usage:Usage}
export type Task={id:string;goal:string;status:string;plan?:{steps:string[]};progress:number;result?:string[];artifacts:string[];approvals:Approval[];pauseRequested:boolean;runId?:string}
export type Listing={sessions:{id:string;updated:number;title?:string}[];model:{id:string;provider:string};harness?:{preset:string;ids?:string[];commands?:string[];themes?:Theme[];ui?:{id:string;text:string}[]}}
