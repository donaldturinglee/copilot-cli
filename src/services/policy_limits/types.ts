import { z } from 'zod/v4'
import { lazySchema } from '../../utilities/lazy_schema.js'

export const PolicyRestrictionSchema = lazySchema(() =>
  z.object({
    allowed: z.boolean(),
  }),
)

export const PolicyLimitsResponseSchema = lazySchema(() =>
  z.object({
    restrictions: z.record(z.string(), PolicyRestrictionSchema()),
  }),
)

export type PolicyLimitsResponse = z.infer<
  ReturnType<typeof PolicyLimitsResponseSchema>
>

export type PolicyLimitsCacheFile = {
  etag?: string
  checksum: string
  restrictions: PolicyLimitsResponse['restrictions']
  fetchedAt: number
}

export type PolicyLimitsFetchResult = {
  success: boolean
  notModified?: boolean
  restrictions?: PolicyLimitsResponse['restrictions']
  etag?: string
  checksum?: string
  error?: string
}
