import type {CallMetric,summarizeUsage} from './usage.ts'
import type {ContextChange} from './context.ts'
import type {Theme} from './theme.ts'
import type {PlanItem,RunSummary} from './run.ts'
export type Approval={id:string;toolCallId:string;tool:string;input:unknown;decision?:boolean;key?:string;dynamic?:boolean}
export type Entry={role:string;text:string;input?:unknown;output?:unknown;callId?:string}
export type Usage={session:ReturnType<typeof summarizeUsage>;turn:ReturnType<typeof summarizeUsage>;calls:CallMetric[];compactions:(ContextChange&{id:number;createdAt:number})[]}
export type Session={id:string;readOnly?:boolean;history:Entry[];resumeTools?:Approval[];state:{status:string;id?:string;approvals?:Approval[]};usage:Usage;plan?:PlanItem[];runs?:RunSummary[]}
export type Listing={sessions:{id:string;updated:number;title?:string;compatible?:boolean}[];model:{id:string;provider:string};harness?:{preset:string;workspace?:{root:string;mode:'read-only'|'edit'};ids?:string[];commands?:string[];themes?:Theme[];ui?:{id:string;text:string}[]}}
