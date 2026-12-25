/**
 * Vendor-neutral stub: first-party overage credit grant API is disabled.
 */

export interface OverageCreditGrantInfo {
  available: boolean
  eligible: boolean
  granted: boolean
  amount_minor_units: number | null
  currency: string | null
}

export interface OverageCreditGrantCacheEntry {
  info: OverageCreditGrantInfo
  timestamp: number
}

export function getCachedOverageCreditGrant(): OverageCreditGrantInfo | null {
  return null
}

export function invalidateOverageCreditGrantCache(): void {
  // No-op
}

export async function refreshOverageCreditGrantCache(): Promise<void> {
  return
}

export function formatGrantAmount(info: OverageCreditGrantInfo): string | null {
  if (info.amount_minor_units == null || !info.currency) return null
  if (info.currency.toUpperCase() === 'USD') {
    const dollars = info.amount_minor_units / 100
    return Number.isInteger(dollars) ? `$${dollars}` : `$${dollars.toFixed(2)}`
  }
  return null
}
