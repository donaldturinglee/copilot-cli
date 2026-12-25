/**
 * Vendor-neutral stub: first-party guest pass referral endpoint is disabled.
 */

import type { AxiosInstance } from 'axios'
import type { ReferralEligibilityResponse } from '../../types/forward.js'

export async function fetchReferralEligibility(_options?: {
  baseUrl?: string
  httpClient?: AxiosInstance
}): Promise<ReferralEligibilityResponse> {
  return { eligible: false }
}
