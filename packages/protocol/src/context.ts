export type ContextChange = {
  beforeChars: number
  afterChars: number
  estimatedBeforeTokens: number
  estimatedAfterTokens: number
  trigger: 'manual' | 'auto' | 'step'
}
