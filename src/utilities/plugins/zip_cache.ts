/**
 * Content-addressed plugin ZIP archive creation, Zip-Slip-hardened extraction,
 * and SHA-256 `PluginZipCache` with TTL and max-entry eviction.
 */

import { createHash } from 'crypto'
import { unzipSync, zipSync, type Zippable } from 'fflate'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'fs'
import { chmod, mkdir, writeFile } from 'fs/promises'
import {
  dirname,
  isAbsolute,
  join,
  normalize,
  relative,
  resolve,
  sep,
} from 'path'
import {
  MAX_ZIP_COMPRESSION_RATIO,
  MAX_ZIP_FILE_COUNT,
  MAX_ZIP_FILE_SIZE,
  MAX_ZIP_TOTAL_SIZE,
  parseZipModes,
} from '../dxt/zip.js'
import { getPluginsDirectory } from './plugin_directories.js'

const SHA256_HEX_REGEX = /^[a-f0-9]{64}$/i
const DEFAULT_ZIP_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000 // 7 days
const DEFAULT_ZIP_CACHE_MAX_ENTRIES = 128
const SOURCE_INDEX_FILENAME = 'sources.json'

/**
 * Computes lowercase SHA-256 hex digest of `data`.
 */
export function computeSha256Hex(data: Buffer | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex')
}

function normalizeSha256(sha256: string): string {
  const trimmed = sha256.trim().toLowerCase()
  if (!SHA256_HEX_REGEX.test(trimmed)) {
    throw new Error(`Invalid SHA-256 digest: "${sha256}"`)
  }
  return trimmed
}

/**
 * Validates that a ZIP archive entry path is strictly relative and free of
 * Zip-Slip path traversal (`..`), null bytes, UNC/absolute roots, or Windows
 * drive-letter / NTFS stream prefixes (`C:\`, `D:foo`, `file:stream`).
 */
export function isSafeZipEntryPath(
  entryName: string,
  resolvedDestDir?: string,
): boolean {
  if (!entryName || entryName.includes('\0')) {
    return false
  }
  if (
    entryName.startsWith('/') ||
    entryName.startsWith('\\') ||
    entryName.includes(':')
  ) {
    return false
  }
  const rawSegments = entryName.split(/[\\/]+/)
  if (rawSegments.some(seg => seg === '..')) {
    return false
  }
  const normalized = normalize(entryName)
  if (
    isAbsolute(entryName) ||
    isAbsolute(normalized) ||
    normalized.startsWith('..')
  ) {
    return false
  }
  const normSegments = normalized.split(/[\\/]+/)
  if (normSegments.includes('..')) {
    return false
  }

  if (resolvedDestDir !== undefined) {
    const root = resolve(resolvedDestDir)
    const targetPath = resolve(root, entryName)
    const rel = relative(root, targetPath)
    if (
      rel.startsWith('..') ||
      isAbsolute(rel) ||
      (targetPath !== root && !targetPath.startsWith(`${root}${sep}`))
    ) {
      return false
    }
  }

  return true
}

/**
 * Builds an in-memory PKZIP buffer from a map of relative entry paths to file
 * contents (`Uint8Array` or UTF-8 `string`).
 */
export function createPluginZipBuffer(
  files: Record<string, Uint8Array | string>,
): Buffer {
  const zippable: Zippable = {}
  for (const [entryPath, content] of Object.entries(files)) {
    zippable[entryPath] =
      typeof content === 'string'
        ? new Uint8Array(Buffer.from(content, 'utf8'))
        : new Uint8Array(
            content.buffer,
            content.byteOffset,
            content.byteLength,
          )
  }
  const zipped = zipSync(zippable, { level: 6 })
  return Buffer.from(zipped.buffer, zipped.byteOffset, zipped.byteLength)
}

/**
 * Extracts `zipBuffer` into `destDir` after pre-validating every archive entry
 * against Zip-Slip path traversal (`..`, absolute paths, drive-letter escapes)
 * and zip-bomb resource limits BEFORE writing any file to disk.
 */
export async function extractPluginZipToDir(
  zipBuffer: Buffer | Uint8Array,
  destDir: string,
): Promise<{ extractedFiles: string[]; sha256: string }> {
  const resolvedDest = resolve(destDir)
  const bytes =
    zipBuffer instanceof Uint8Array
      ? new Uint8Array(
          zipBuffer.buffer,
          zipBuffer.byteOffset,
          zipBuffer.byteLength,
        )
      : new Uint8Array(zipBuffer)
  const sha256 = computeSha256Hex(bytes)

  let fileCount = 0
  let cumulativeBytes = 0

  const unzipped = unzipSync(bytes, {
    filter(file) {
      fileCount++
      if (fileCount > MAX_ZIP_FILE_COUNT) {
        throw new Error(
          `Plugin archive exceeds maximum entry count (${MAX_ZIP_FILE_COUNT})`,
        )
      }
      if (!isSafeZipEntryPath(file.name, resolvedDest)) {
        throw new Error(
          `Unsafe ZIP entry path rejected (Zip-Slip defense): "${file.name}"`,
        )
      }
      if (file.originalSize > MAX_ZIP_FILE_SIZE) {
        throw new Error(
          `Archive entry "${file.name}" exceeds 512MB uncompressed limit`,
        )
      }
      if (
        file.size > 0 &&
        file.originalSize / file.size > MAX_ZIP_COMPRESSION_RATIO &&
        file.originalSize > 1024 * 1024
      ) {
        throw new Error(
          `Suspicious compression ratio on "${file.name}" (zip-bomb guard)`,
        )
      }
      cumulativeBytes += file.originalSize
      if (cumulativeBytes > MAX_ZIP_TOTAL_SIZE) {
        throw new Error('Plugin archive exceeds 1GB total uncompressed limit')
      }
      return true
    },
  })

  // Pre-flight check on every decoded entry BEFORE creating directories or writing files
  const validatedEntries: Array<{
    rawName: string
    posixRelPath: string
    targetPath: string
    isDirectory: boolean
    content: Uint8Array
  }> = []

  for (const [rawName, content] of Object.entries(unzipped)) {
    if (!isSafeZipEntryPath(rawName, resolvedDest)) {
      throw new Error(
        `Unsafe ZIP entry path rejected (Zip-Slip defense): "${rawName}"`,
      )
    }
    const targetPath = resolve(resolvedDest, rawName)
    const rel = relative(resolvedDest, targetPath)
    if (
      rel.startsWith('..') ||
      isAbsolute(rel) ||
      (targetPath !== resolvedDest &&
        !targetPath.startsWith(`${resolvedDest}${sep}`))
    ) {
      throw new Error(
        `Archive entry escaped destination directory: "${rawName}"`,
      )
    }
    const isDirectory = rawName.endsWith('/') || rawName.endsWith('\\')
    const posixRelPath = rel.split(sep).join('/')
    validatedEntries.push({
      rawName,
      posixRelPath,
      targetPath,
      isDirectory,
      content,
    })
  }

  const modes = parseZipModes(bytes)
  await mkdir(resolvedDest, { recursive: true, mode: 0o755 })

  const extractedFiles: string[] = []
  for (const entry of validatedEntries) {
    if (entry.isDirectory) {
      await mkdir(entry.targetPath, { recursive: true })
      continue
    }
    await mkdir(dirname(entry.targetPath), { recursive: true })
    await writeFile(entry.targetPath, entry.content)
    const mode = modes.get(entry.rawName)
    if (
      mode !== undefined &&
      (mode & 0o111) !== 0 &&
      process.platform !== 'win32'
    ) {
      await chmod(entry.targetPath, mode & 0o777).catch(() => {})
    }
    if (entry.posixRelPath) {
      extractedFiles.push(entry.posixRelPath)
    }
  }

  extractedFiles.sort()
  return { extractedFiles, sha256 }
}

export interface PluginZipCacheOptions {
  /** Base plugin cache directory; archives are stored under `<cacheDir>/zips/<sha256>.zip`. */
  cacheDir?: string
  /** Archive TTL in milliseconds before automatic expiry (default: 7 days). */
  ttlMs?: number
  /** Maximum cached archives retained before oldest entries are evicted (default: 128). */
  maxEntries?: number
  /** Clock function override for deterministic TTL testing. */
  now?: () => number
}

export interface CachedZipInfo {
  sha256: string
  zipPath: string
  sizeBytes: number
  mtimeMs: number
}

interface SourceIndexRecord {
  sha256: string
  signature?: string
  updatedAt: number
}

/**
 * Content-addressed plugin ZIP cache storing verified archives under
 * `<pluginCacheDir>/zips/<sha256>.zip` with TTL expiry and LRU/mtime eviction.
 */
export class PluginZipCache {
  private readonly customCacheDir: string | undefined
  private readonly ttlMs: number
  private readonly maxEntries: number
  private readonly now: () => number

  constructor(options?: PluginZipCacheOptions) {
    this.customCacheDir = options?.cacheDir
      ? resolve(options.cacheDir)
      : undefined
    this.ttlMs = options?.ttlMs ?? DEFAULT_ZIP_CACHE_TTL_MS
    this.maxEntries = options?.maxEntries ?? DEFAULT_ZIP_CACHE_MAX_ENTRIES
    this.now = options?.now ?? (() => Date.now())
  }

  /**
   * Returns the `<pluginCacheDir>/zips` directory path.
   */
  getZipsDir(): string {
    const base = this.customCacheDir ?? getPluginsDirectory()
    return join(base, 'zips')
  }

  /**
   * Returns the full path `<pluginCacheDir>/zips/<sha256>.zip` for a validated SHA-256 hex digest.
   */
  getZipPath(sha256: string): string {
    const norm = normalizeSha256(sha256)
    return join(this.getZipsDir(), `${norm}.zip`)
  }

  /**
   * Stores `zipBuffer` in `<pluginCacheDir>/zips/<sha256>.zip` atomically and
   * enforces `maxEntries` eviction.
   */
  put(zipBuffer: Buffer | Uint8Array): { sha256: string; zipPath: string } {
    const sha256 = computeSha256Hex(zipBuffer)
    const zipsDir = this.getZipsDir()
    mkdirSync(zipsDir, { recursive: true, mode: 0o700 })

    const zipPath = join(zipsDir, `${sha256}.zip`)
    const nowSec = this.now() / 1000
    if (existsSync(zipPath)) {
      try {
        utimesSync(zipPath, nowSec, nowSec)
      } catch {
        // Ignore utimes failure on read-only mounts
      }
      return { sha256, zipPath }
    }

    const tmpPath = `${zipPath}.tmp.${process.pid}.${Date.now()}`
    writeFileSync(tmpPath, zipBuffer, { mode: 0o600 })
    try {
      utimesSync(tmpPath, nowSec, nowSec)
    } catch {
      // Ignore utimes failure
    }
    renameSync(tmpPath, zipPath)

    if (this.maxEntries > 0) {
      this.evictToMaxEntries(this.maxEntries)
    }

    return { sha256, zipPath }
  }

  /**
   * Retrieves a cached archive buffer by SHA-256, returning `null` if missing,
   * expired past `ttlMs`, or corrupted on disk.
   */
  get(sha256: string): Buffer | null {
    let zipPath: string
    let normSha: string
    try {
      normSha = normalizeSha256(sha256)
      zipPath = this.getZipPath(normSha)
    } catch {
      return null
    }

    if (!existsSync(zipPath)) {
      return null
    }

    try {
      const stats = statSync(zipPath)
      if (this.ttlMs > 0 && this.now() - stats.mtimeMs > this.ttlMs) {
        rmSync(zipPath, { force: true })
        return null
      }
      const buf = readFileSync(zipPath)
      if (computeSha256Hex(buf) !== normSha) {
        rmSync(zipPath, { force: true })
        return null
      }
      return buf
    } catch {
      return null
    }
  }

  /**
   * Returns true if a non-expired, integrity-verified archive for `sha256` is cached.
   */
  has(sha256: string): boolean {
    return this.get(sha256) !== null
  }

  /**
   * Extracts a cached archive by `sha256` into `destDir`, returning `null` on cache miss.
   */
  async extract(
    sha256: string,
    destDir: string,
  ): Promise<{ extractedFiles: string[]; sha256: string } | null> {
    const buf = this.get(sha256)
    if (!buf) {
      return null
    }
    return extractPluginZipToDir(buf, destDir)
  }

  /**
   * Removes `<sha256>.zip` from the cache if present.
   */
  delete(sha256: string): boolean {
    let zipPath: string
    try {
      zipPath = this.getZipPath(sha256)
    } catch {
      return false
    }
    if (!existsSync(zipPath)) {
      return false
    }
    rmSync(zipPath, { force: true })
    return true
  }

  /**
   * Lists all cached `<sha256>.zip` entries sorted newest-first by `mtimeMs`.
   */
  list(): CachedZipInfo[] {
    const zipsDir = this.getZipsDir()
    if (!existsSync(zipsDir)) {
      return []
    }
    const items: CachedZipInfo[] = []
    for (const entry of readdirSync(zipsDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.zip')) {
        continue
      }
      const stem = entry.name.slice(0, -4).toLowerCase()
      if (!SHA256_HEX_REGEX.test(stem)) {
        continue
      }
      const zipPath = join(zipsDir, entry.name)
      try {
        const stats = statSync(zipPath)
        items.push({
          sha256: stem,
          zipPath,
          sizeBytes: stats.size,
          mtimeMs: stats.mtimeMs,
        })
      } catch {
        // Ignore racing deletion
      }
    }
    items.sort((a, b) => b.mtimeMs - a.mtimeMs)
    return items
  }

  /**
   * Evicts cached archives older than `ttlOverrideMs` (defaults to `this.ttlMs`).
   */
  evictExpired(ttlOverrideMs?: number): {
    evictedSha256s: string[]
    freedBytes: number
  } {
    const effectiveTtl = ttlOverrideMs ?? this.ttlMs
    const evictedSha256s: string[] = []
    let freedBytes = 0
    if (effectiveTtl <= 0) {
      return { evictedSha256s, freedBytes }
    }

    const currentNow = this.now()
    for (const item of this.list()) {
      if (currentNow - item.mtimeMs > effectiveTtl) {
        rmSync(item.zipPath, { force: true })
        evictedSha256s.push(item.sha256)
        freedBytes += item.sizeBytes
      }
    }
    return { evictedSha256s, freedBytes }
  }

  /**
   * Evicts oldest archives when cached count exceeds `limit` (defaults to `this.maxEntries`).
   */
  evictToMaxEntries(limit?: number): {
    evictedSha256s: string[]
    freedBytes: number
  } {
    const maxCount = limit ?? this.maxEntries
    const evictedSha256s: string[] = []
    let freedBytes = 0
    if (maxCount < 0) {
      return { evictedSha256s, freedBytes }
    }

    const all = this.list()
    for (let i = maxCount; i < all.length; i++) {
      const victim = all[i]!
      rmSync(victim.zipPath, { force: true })
      evictedSha256s.push(victim.sha256)
      freedBytes += victim.sizeBytes
    }
    return { evictedSha256s, freedBytes }
  }

  /**
   * Clears all cached archives and source mappings in `<pluginCacheDir>/zips`.
   */
  clear(): { removedCount: number; freedBytes: number } {
    const all = this.list()
    let freedBytes = 0
    for (const item of all) {
      rmSync(item.zipPath, { force: true })
      freedBytes += item.sizeBytes
    }
    const indexPath = join(this.getZipsDir(), SOURCE_INDEX_FILENAME)
    if (existsSync(indexPath)) {
      rmSync(indexPath, { force: true })
    }
    return { removedCount: all.length, freedBytes }
  }

  /**
   * Records a mapping from a source URL/path to its content `sha256` for repeat lookups.
   */
  recordSource(
    sourceKey: string,
    sha256: string,
    signature?: string,
  ): void {
    const normSha = normalizeSha256(sha256)
    const zipsDir = this.getZipsDir()
    mkdirSync(zipsDir, { recursive: true, mode: 0o700 })
    const current = this.readSourceIndex()
    current[sourceKey] = {
      sha256: normSha,
      ...(signature ? { signature } : {}),
      updatedAt: this.now(),
    }
    const indexPath = join(zipsDir, SOURCE_INDEX_FILENAME)
    const tmpPath = `${indexPath}.tmp.${process.pid}.${Date.now()}`
    writeFileSync(tmpPath, `${JSON.stringify(current, null, 2)}\n`, 'utf8')
    renameSync(tmpPath, indexPath)
  }

  /**
   * Looks up a previously cached `sha256` for `sourceKey` when still within TTL.
   */
  getSha256ForSource(
    sourceKey: string,
    expectedSignature?: string,
  ): string | null {
    const current = this.readSourceIndex()
    const rec = current[sourceKey]
    if (!rec) {
      return null
    }
    if (
      this.ttlMs > 0 &&
      this.now() - rec.updatedAt > this.ttlMs
    ) {
      return null
    }
    if (
      expectedSignature !== undefined &&
      rec.signature !== expectedSignature
    ) {
      return null
    }
    return this.has(rec.sha256) ? rec.sha256 : null
  }

  private readSourceIndex(): Record<string, SourceIndexRecord> {
    const indexPath = join(this.getZipsDir(), SOURCE_INDEX_FILENAME)
    if (!existsSync(indexPath)) {
      return {}
    }
    try {
      const parsed: unknown = JSON.parse(readFileSync(indexPath, 'utf8'))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, SourceIndexRecord>
      }
    } catch {
      // Fall back to empty index
    }
    return {}
  }
}
