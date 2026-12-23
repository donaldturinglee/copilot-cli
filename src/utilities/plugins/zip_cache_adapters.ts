/**
 * Local file and HTTP(S) `.zip` archive fetching & extraction adapters backed
 * by `PluginZipCache` and SHA-256 integrity verification.
 */

import { existsSync, readdirSync, statSync } from 'fs'
import { readFile } from 'fs/promises'
import { join, resolve } from 'path'
import { fileURLToPath } from 'url'
import { findPluginManifestPath } from './plugin_directories.js'
import {
  computeSha256Hex,
  extractPluginZipToDir,
  PluginZipCache,
} from './zip_cache.js'

const SHA256_HEX_REGEX = /^[a-f0-9]{64}$/i

export interface FetchAndExtractArchiveOptions {
  cache?: PluginZipCache
  expectedSha256?: string
  fetchFn?: typeof fetch
}

export interface FetchAndExtractArchiveResult {
  installPath: string
  sha256: string
  fromCache: boolean
}

function isHttpUrl(raw: string): boolean {
  return /^https?:\/\//i.test(raw)
}

function resolveExtractedPluginRoot(destDir: string): string {
  const resolvedDest = resolve(destDir)
  if (findPluginManifestPath(resolvedDest)) {
    return resolvedDest
  }
  // Support GitHub/release ZIP archives that wrap the plugin inside a single top-level folder
  try {
    const entries = readdirSync(resolvedDest, { withFileTypes: true })
    if (entries.length === 1 && entries[0]?.isDirectory()) {
      const singleSubDir = join(resolvedDest, entries[0].name)
      if (findPluginManifestPath(singleSubDir)) {
        return singleSubDir
      }
    }
  } catch {
    // Keep resolvedDest
  }
  return resolvedDest
}

/**
 * Fetches or reads a `.zip` plugin archive from a local filesystem path,
 * `file://` URL, or `http(s)://` URL, verifies `expectedSha256` when supplied,
 * caches the verified archive in `PluginZipCache`, and extracts it to `destDir`.
 */
export async function fetchAndExtractPluginArchive(
  sourceUrlOrPath: string,
  destDir: string,
  opts?: FetchAndExtractArchiveOptions,
): Promise<FetchAndExtractArchiveResult> {
  const trimmedSource = sourceUrlOrPath.trim()
  if (!trimmedSource) {
    throw new Error('Plugin archive source path or URL cannot be empty.')
  }

  const cache = opts?.cache
  const expectedSha = opts?.expectedSha256?.trim().toLowerCase()
  if (expectedSha !== undefined && !SHA256_HEX_REGEX.test(expectedSha)) {
    throw new Error(
      `Invalid expectedSha256 format: "${opts?.expectedSha256}" (expected 64 hex characters)`,
    )
  }

  // 1. Content-addressed cache hit when expectedSha256 is already cached
  if (cache && expectedSha) {
    const cachedBuffer = cache.get(expectedSha)
    if (cachedBuffer) {
      await extractPluginZipToDir(cachedBuffer, destDir)
      return {
        installPath: resolveExtractedPluginRoot(destDir),
        sha256: expectedSha,
        fromCache: true,
      }
    }
  }

  // 2. Source-keyed cache hit for repeat fetches without explicit expectedSha256
  const httpSource = isHttpUrl(trimmedSource)
  let localPath: string | null = null
  let localSignature: string | undefined

  if (!httpSource) {
    localPath = trimmedSource.startsWith('file://')
      ? fileURLToPath(trimmedSource)
      : resolve(trimmedSource)
    if (!existsSync(localPath)) {
      throw new Error(`Plugin archive file not found: ${localPath}`)
    }
    const st = statSync(localPath)
    localSignature = `${st.size}:${Math.trunc(st.mtimeMs)}`
  }

  const sourceKey = httpSource ? trimmedSource : (localPath ?? trimmedSource)
  if (cache && !expectedSha) {
    const mappedSha = cache.getSha256ForSource(sourceKey, localSignature)
    if (mappedSha) {
      const cachedBuffer = cache.get(mappedSha)
      if (cachedBuffer) {
        await extractPluginZipToDir(cachedBuffer, destDir)
        return {
          installPath: resolveExtractedPluginRoot(destDir),
          sha256: mappedSha,
          fromCache: true,
        }
      }
    }
  }

  // 3. Read bytes from HTTP(S) or local disk
  let rawBuffer: Buffer
  if (httpSource) {
    const fetchImpl = opts?.fetchFn ?? globalThis.fetch
    const response = await fetchImpl(trimmedSource)
    if (!response.ok) {
      throw new Error(
        `Failed to download plugin archive from "${trimmedSource}": HTTP ${response.status} ${response.statusText}`,
      )
    }
    const arrayBuffer = await response.arrayBuffer()
    rawBuffer = Buffer.from(arrayBuffer)
  } else {
    rawBuffer = await readFile(localPath!)
  }

  // 4. Verify SHA-256 before extraction or caching
  const actualSha256 = computeSha256Hex(rawBuffer)
  if (expectedSha && actualSha256 !== expectedSha) {
    throw new Error(
      `Plugin archive SHA-256 mismatch for "${trimmedSource}": expected ${expectedSha}, got ${actualSha256}`,
    )
  }

  // 5. Extract first (validates Zip-Slip & archive safety before writing to cache)
  await extractPluginZipToDir(rawBuffer, destDir)

  if (cache) {
    cache.put(rawBuffer)
    cache.recordSource(sourceKey, actualSha256, localSignature)
  }

  return {
    installPath: resolveExtractedPluginRoot(destDir),
    sha256: actualSha256,
    fromCache: false,
  }
}
