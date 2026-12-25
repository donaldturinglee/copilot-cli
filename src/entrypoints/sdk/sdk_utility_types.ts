import type { Usage } from '../../types/llm_ir.js'

export type NonNullableUsage = {
  [K in keyof Usage]: NonNullable<Usage[K]>
} & {
  input_tokens: number
  output_tokens: number
  cache_creation_input_tokens: number
  cache_read_input_tokens: number
}
