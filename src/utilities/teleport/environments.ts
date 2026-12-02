import axios from 'axios'
import { getOauthConfig } from '../../constants/oauth.js'
import { logForDebugging } from '../debug.js'
import { buildTeleportHeaders } from './api.js'
import {
  type EnvironmentResource,
  EnvironmentsResponseSchema,
} from './types.js'

export async function fetchEnvironments(options?: {
  baseUrl?: string
  accessToken?: string
  orgUuid?: string
}): Promise<EnvironmentResource[]> {
  const { headers } = await buildTeleportHeaders(options)
  const baseUrl = (options?.baseUrl ?? getOauthConfig().BASE_API_URL).replace(
    /\/+$/,
    '',
  )
  const response = await axios.get(
    `${baseUrl}/v1/environment_providers/environments`,
    { headers, timeout: 15_000 },
  )

  const parsed = EnvironmentsResponseSchema.safeParse(response.data)
  if (!parsed.success) {
    if (Array.isArray(response.data?.data)) {
      return response.data.data as EnvironmentResource[]
    }
    logForDebugging(
      `[teleport/environments] Unexpected schema: ${parsed.error.message}`,
    )
    return []
  }
  return parsed.data.environments
}
