import { z } from 'zod'
import { configuredPreset } from '../presets/index.ts'

export const DEFAULT_MAX_OUTPUT_TOKENS = 32768
/** 单次运行的资源边界；Token 上限以供应商已报告的用量为准，而非计费保证。 */
export function runLimits(env: NodeJS.ProcessEnv = process.env) {
  const number = (key: string, fallback: number, min: number, max: number) =>
    z.coerce
      .number()
      .int()
      .min(min)
      .max(max)
      .parse(env[key] || fallback)
  const configured = configuredPreset(env)
  const base = {
    steps: number('AGENT_MAX_STEPS', 8, 1, 32),
    timeout: number('AGENT_RUN_TIMEOUT_MS', 180000, 1000, 900000),
    output:
      env.AGENT_MAX_OUTPUT_TOKENS === 'auto'
        ? null
        : number('AGENT_MAX_OUTPUT_TOKENS', DEFAULT_MAX_OUTPUT_TOKENS, 64, 1_000_000),
    tokens: number('AGENT_RUN_MAX_TOKENS', 200000, 1, 10000000),
  }
  return {
    steps: Math.min(base.steps, configured.steps ?? base.steps),
    timeout: Math.min(base.timeout, configured.timeout ?? base.timeout),
    output:
      configured.output === undefined
        ? base.output
        : Math.min(base.output ?? Infinity, configured.output),
    tokens: Math.min(base.tokens, configured.tokens ?? base.tokens),
  }
}
