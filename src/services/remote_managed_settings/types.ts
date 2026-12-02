import { z } from 'zod/v4'
import { lazySchema } from '../../utilities/lazy_schema.js'
import type { SettingsJson } from '../../utilities/settings/types.js'

export const RemoteManagedSettingsResponseSchema = lazySchema(() =>
  z.object({
    checksum: z.string(),
    settings: z.record(z.string(), z.unknown()),
  }),
)

export type RemoteManagedSettingsPayload = z.infer<
  ReturnType<typeof RemoteManagedSettingsResponseSchema>
>

export type RemoteManagedSettingsCacheFile = {
  checksum: string
  etag?: string
  settings: SettingsJson
  fetchedAt: number
}

export type RemoteManagedSettingsFetchResult = {
  success: boolean
  notModified?: boolean
  settings?: SettingsJson
  checksum?: string
  etag?: string
  error?: string
}
