/**
 * Vendor-neutral stub: first-party OAuth subscription utilization endpoint
 * (`/api/oauth/usage`) is permanently disabled.
 */

export interface UtilizationResponse {
  five_hour?: { utilization?: number; resets_at?: string | null }
  seven_day?: { utilization?: number; resets_at?: string | null }
  [key: string]: unknown
}

export async function fetchUtilization(): Promise<UtilizationResponse | null> {
  return null
}
