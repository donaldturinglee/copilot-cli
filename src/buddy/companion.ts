import { getGlobalConfig } from '../utilities/config.js'
import { isFeatureEnabled } from '../utilities/feature_flags.js'
import {
  type Companion,
  type CompanionBones,
  EYES,
  HATS,
  RARITIES,
  RARITY_WEIGHTS,
  type Rarity,
  SPECIES,
  STAT_NAMES,
  type StatName,
} from './types.js'

const SALT = 'friend-2026-401'

/**
 * Deterministic Mulberry32 32-bit seeded PRNG.
 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function hashCompanionSeed(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

function pick<T>(rng: () => number, arr: readonly T[]): T {
  return arr[Math.floor(rng() * arr.length)]!
}

function rollRarity(rng: () => number): Rarity {
  const total = Object.values(RARITY_WEIGHTS).reduce((a, b) => a + b, 0)
  let r = rng() * total
  for (const rarity of RARITIES) {
    r -= RARITY_WEIGHTS[rarity]
    if (r < 0) return rarity
  }
  return 'common'
}

const RARITY_FLOOR: Record<Rarity, number> = {
  common: 5,
  uncommon: 15,
  rare: 25,
  epic: 35,
  legendary: 50,
}

function rollStats(
  rng: () => number,
  rarity: Rarity,
): Record<StatName, number> {
  const floor = RARITY_FLOOR[rarity]
  const peak = pick(rng, STAT_NAMES)
  let dump = pick(rng, STAT_NAMES)
  while (dump === peak) {
    dump = pick(rng, STAT_NAMES)
  }

  const stats = {} as Record<StatName, number>
  for (const name of STAT_NAMES) {
    if (name === peak) {
      stats[name] = Math.min(100, floor + 50 + Math.floor(rng() * 30))
    } else if (name === dump) {
      stats[name] = Math.max(1, floor - 10 + Math.floor(rng() * 15))
    } else {
      stats[name] = floor + Math.floor(rng() * 40)
    }
  }
  return stats
}

export type CompanionRoll = {
  bones: CompanionBones
  inspirationSeed: number
}

function rollFromRng(rng: () => number): CompanionRoll {
  const rarity = rollRarity(rng)
  const bones: CompanionBones = {
    rarity,
    species: pick(rng, SPECIES),
    eye: pick(rng, EYES),
    hat: rarity === 'common' ? 'none' : pick(rng, HATS),
    shiny: rng() < 0.01,
    stats: rollStats(rng, rarity),
  }
  return {
    bones,
    inspirationSeed: Math.floor(rng() * 1e9),
  }
}

let rollCache: { key: string; value: CompanionRoll } | undefined

export function rollCompanion(userId: string): CompanionRoll {
  const key = `${userId}${SALT}`
  if (rollCache?.key === key) return rollCache.value
  const value = rollFromRng(mulberry32(hashCompanionSeed(key)))
  rollCache = { key, value }
  return value
}

export function rollCompanionWithSeed(seed: string): CompanionRoll {
  return rollFromRng(mulberry32(hashCompanionSeed(seed)))
}

export function isBuddyEnabled(): boolean {
  return isFeatureEnabled('BUDDY')
}

export function getCompanion(): Companion | undefined {
  if (!isBuddyEnabled()) return undefined
  const cfg = getGlobalConfig()
  const stored = cfg.companion
  if (!stored) return undefined
  const userId = cfg.oauthAccount?.accountUuid ?? cfg.userID ?? 'anon'
  const { bones } = rollCompanion(userId)
  return {
    name: typeof stored.name === 'string' ? stored.name : 'Buddy',
    personality:
      typeof stored['personality'] === 'string'
        ? (stored['personality'] as string)
        : 'curious',
    hatchedAt:
      typeof stored['hatchedAt'] === 'number'
        ? (stored['hatchedAt'] as number)
        : 0,
    ...bones,
  }
}
