import type {CallMetric,summarizeUsage} from './usage.ts'
import type {ContextChange} from './context.ts'
import type {Theme} from './theme.ts'
import type {PlanItem,RunSummary,JobSummary} from './run.ts'
export type Approval={id:string;toolCallId:string;tool:string;input:unknown;decision?:boolean;key?:string;dynamic?:boolean}
export type Entry={role:string;text:string;input?:unknown;output?:unknown;callId?:string}
export type Usage={session:ReturnType<typeof summarizeUsage>;turn:ReturnType<typeof summarizeUsage>;calls:CallMetric[];compactions:(ContextChange&{id:number;createdAt:number})[]}
export type PublicProfile={id:string;label:string;provider:string;model:string;available:boolean;contextWindow:number|null}
export type Session={id:string;model?:PublicProfile;readOnly?:boolean;history:Entry[];resumeTools?:Approval[];state:{status:string;id?:string;approvals?:Approval[]};usage:Usage;plan?:PlanItem[];runs?:RunSummary[];jobs?:JobSummary[]}
export type Listing={profiles?:PublicProfile[];defaultProfile?:string;sessions:{id:string;updated:number;title?:string;compatible?:boolean;profile?:string}[];model:{id:string;provider:string};harness?:{preset:string;workspace?:{root:string;mode:'read-only'|'edit'};ids?:string[];commands?:string[];themes?:Theme[];ui?:{id:string;text:string}[]}}
