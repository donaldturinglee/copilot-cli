import { setCompatSessionIdTranslator } from '../constants/product.js'

const TAG_INDEX = 1
const SESSION_COMPAT_TAG = '01'

export function extractTag(id: string): string | undefined {
  const parts = id.split('_')
  return parts.length >= 3 ? parts[TAG_INDEX] : undefined
}

/**
 * Translates tagged v2 `cse_*` session IDs to `session_*` for endpoints that
 * still validate legacy prefix formatting.
 */
export function toCompatSessionId(id: string): string {
  if (id.startsWith('cse_')) {
    return 'session_' + id.slice('cse_'.length)
  }
  return id
}

setCompatSessionIdTranslator(toCompatSessionId)

/**
 * Translates compat `session_01*` IDs back to `cse_01*` for v2 session infra.
 */
export function toInfraSessionId(id: string): string {
  if (id.startsWith('session_') && extractTag(id) === SESSION_COMPAT_TAG) {
    return 'cse_' + id.slice('session_'.length)
  }
  return id
}

/**
 * Fixed-capacity ring-buffer UUID set for echo suppression and inbound
 * deduplication without unbounded memory growth.
 */
export class BoundedUuidSet {
  private readonly maxCapacity: number
  private readonly ring: (string | undefined)[]
  private readonly present = new Set<string>()
  private writePos = 0

  constructor(capacity = 2000) {
    if (capacity < 1) {
      throw new RangeError('BoundedUuidSet capacity must be >= 1')
    }
    this.maxCapacity = capacity
    this.ring = new Array<string | undefined>(capacity)
  }

  add(id: string): void {
    if (this.present.has(id)) return
    const evicted = this.ring[this.writePos]
    if (evicted !== undefined) {
      this.present.delete(evicted)
    }
    this.ring[this.writePos] = id
    this.present.add(id)
    this.writePos = (this.writePos + 1) % this.maxCapacity
  }

  has(id: string): boolean {
    return this.present.has(id)
  }

  get size(): number {
    return this.present.size
  }

  get capacity(): number {
    return this.maxCapacity
  }

  clear(): void {
    this.present.clear()
    this.ring.fill(undefined)
    this.writePos = 0
  }
}

export { BoundedUuidSet as BoundedUUIDSet }
