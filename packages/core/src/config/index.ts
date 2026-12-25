import { z } from 'zod'
import {readFileSync,statSync} from 'node:fs'

const baseURL = z.url({ protocol: /^https?$/ }).refine(value => {
  try {const url=new URL(value);return !url.username&&!url.password&&!url.search&&!url.hash}
  catch{return false}
}, 'Base URL 不应包含凭据、查询参数或片段')
const providerSchema=z.enum(['openai','openai-responses','anthropic','compatible','google'])
const baseConfig=z.object({provider:providerSchema,model:z.string().trim().min(1).max(200),apiKey:z.string().min(1).optional(),baseURL:baseURL.optional()}).strict()
export const configSchema=baseConfig.superRefine((config,ctx)=>{
 if(config.provider==='compatible'&&!config.baseURL)ctx.addIssue({code:'custom',path:['baseURL'],message:'兼容接口必须设置 AGENT_BASE_URL'})
})
export type Config=z.infer<typeof configSchema>
const profileId=z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/)
const profileSchema=baseConfig.omit({apiKey:true}).extend({
 id:profileId,label:z.string().trim().min(1).max(100).optional(),
 apiKeyEnv:z.string().regex(/^[A-Z_][A-Z0-9_]{0,99}$/).optional(),
 contextWindow:z.number().int().min(1024).max(10_000_000).optional(),
}).strict()
const catalogSchema=z.object({default:profileId,profiles:z.array(profileSchema).min(1).max(32)}).strict()
export type ModelProfile={id:string;label:string;config:Config;available:boolean;contextWindow?:number;explicit:boolean}
function invalid(result:{error:z.ZodError}){return Error('配置无效：'+result.error.issues.map(i=>i.path.join('.')+' '+i.message).join('；'))}
function envConfig(env:NodeJS.ProcessEnv):Config{
 const result=configSchema.safeParse({provider:env.AGENT_PROVIDER||'openai',model:env.AGENT_MODEL,apiKey:env.AGENT_API_KEY||undefined,baseURL:env.AGENT_BASE_URL||undefined})
 if(!result.success)throw invalid(result)
 return result.data
}
/** 显式本地模型目录；文件不接受密钥，只接受环境变量名称。 */
export function loadProfiles(env:NodeJS.ProcessEnv=process.env){
 if(!env.AGENT_PROFILES_FILE)return {defaultId:'default',profiles:[{id:'default',label:'默认配置',config:envConfig(env),available:true,explicit:false}] as ModelProfile[]}
 let value:unknown
 try{if(statSync(env.AGENT_PROFILES_FILE).size>128*1024)throw Error();value=JSON.parse(readFileSync(env.AGENT_PROFILES_FILE,'utf8'))}
 catch{throw Error('配置无效：模型目录无法读取或超过上限')}
 const parsed=catalogSchema.safeParse(value)
 if(!parsed.success)throw invalid(parsed)
 const ids=new Set<string>()
 const profiles:ModelProfile[]=parsed.data.profiles.map(p=>{
  if(ids.has(p.id))throw Error('配置无效：模型配置 ID 重复');ids.add(p.id)
  const config=configSchema.safeParse({provider:p.provider,model:p.model,baseURL:p.baseURL,apiKey:p.apiKeyEnv?env[p.apiKeyEnv]||undefined:undefined})
  if(!config.success)throw invalid(config)
  return {id:p.id,label:p.label??p.id,config:config.data,available:!p.apiKeyEnv||!!env[p.apiKeyEnv],contextWindow:p.contextWindow,explicit:true}
 })
 if(!ids.has(parsed.data.default))throw Error('配置无效：默认模型配置不存在')
 return {defaultId:parsed.data.default,profiles}
}
export function resolveProfile(env:NodeJS.ProcessEnv=process.env,id?:string){
 const catalog=loadProfiles(env),profile=catalog.profiles.find(p=>p.id===(id??(env.AGENT_PROFILE||catalog.defaultId)))
 if(!profile?.available)throw Error('配置无效：模型配置不存在或缺少指定环境变量')
 return profile
}
export function profileEnvironment(env:NodeJS.ProcessEnv,profile:ModelProfile):NodeJS.ProcessEnv{
 return {...env,AGENT_PROFILE_SCOPE:profile.explicit?profile.id:undefined, ...(profile.contextWindow?{AGENT_CONTEXT_WINDOW:String(profile.contextWindow)}:{})}
}
export function publicProfile(profile:ModelProfile){return {id:profile.id,label:profile.label,provider:profile.config.provider,model:profile.config.model,available:profile.available,contextWindow:profile.contextWindow??null}}
export function loadConfig(env:NodeJS.ProcessEnv=process.env):Config{return resolveProfile(env).config}
