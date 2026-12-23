/**
 * Release binary download, SHA-256 checksum verification, installed version
 * discovery, and atomic version rollback utilities.
 */

import { createHash, timingSafeEqual } from 'crypto'
import {
  copyFile,
  mkdir,
  readdir,
  readlink,
  stat,
  symlink,
  unlink,
} from 'fs/promises'
import { dirname, join } from 'path'
import * as semver from 'semver'
import { getNativeInstallPaths } from './installer.js'
import { acquirePidUpgradeLock } from './pid_lock.js'

export function computeSha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex')
}

export function verifySha256Checksum(
  data: Buffer,
  expectedHex: string,
): boolean {
  const cleaned = expectedHex
    .trim()
    .toLowerCase()
    .replace(/^sha256:/, '')
  if (!/^[0-9a-f]{64}$/.test(cleaned)) {
    return false
  }
  const actualHex = computeSha256Hex(data)
  return timingSafeEqual(
    Buffer.from(actualHex, 'hex'),
    Buffer.from(cleaned, 'hex'),
  )
}

export interface DownloadReleaseBinaryOptions {
  version?: string
  baseUrl?: string
  expectedSha256?: string
  fetchFn?: typeof fetch
}

export interface DownloadReleaseBinaryResult {
  version: string
  data: Buffer
  sha256: string
}

export async function downloadReleaseBinary(
  opts: DownloadReleaseBinaryOptions,
): Promise<DownloadReleaseBinaryResult> {
  const fetchImpl = opts.fetchFn ?? globalThis.fetch
  const baseUrl = (
    opts.baseUrl ??
    process.env.COPILOT_CLI_RELEASE_URL ??
    'https://releases.copilot-cli.local'
  ).replace(/\/+$/, '')

  let targetVersion = opts.version?.trim()
  let metadataSha256: string | undefined

  if (!targetVersion || targetVersion === 'latest') {
    const latestRes = await fetchImpl(`${baseUrl}/latest`)
    if (!latestRes.ok) {
      throw new Error(
        `Failed to fetch latest release metadata (${latestRes.status} ${latestRes.statusText})`,
      )
    }
    const rawBody = (await latestRes.text()).trim()
    if (rawBody.startsWith('{')) {
      const parsed = JSON.parse(rawBody) as {
        version?: unknown
        sha256?: unknown
      }
      if (typeof parsed.version !== 'string' || !parsed.version.trim()) {
        throw new Error('Latest release metadata JSON is missing "version"')
      }
      targetVersion = parsed.version.trim()
      if (typeof parsed.sha256 === 'string' && parsed.sha256.trim()) {
        metadataSha256 = parsed.sha256.trim()
      }
    } else {
      targetVersion = rawBody
    }
  }

  if (!targetVersion || !semver.valid(targetVersion)) {
    throw new Error(`Invalid release version "${targetVersion ?? ''}"`)
  }

  const ext = process.platform === 'win32' ? '.exe' : ''
  const artifactName = `copilot-${process.platform}-${process.arch}${ext}`
  const binaryUrl = `${baseUrl}/releases/${targetVersion}/${artifactName}`

  const binaryRes = await fetchImpl(binaryUrl)
  if (!binaryRes.ok) {
    throw new Error(
      `Failed to download release binary ${targetVersion} (${binaryRes.status} ${binaryRes.statusText})`,
    )
  }

  const arrayBuf = await binaryRes.arrayBuffer()
  const data = Buffer.from(arrayBuf)
  const sha256 = computeSha256Hex(data)

  const expected = opts.expectedSha256 ?? metadataSha256
  if (expected && !verifySha256Checksum(data, expected)) {
    throw new Error(
      `SHA-256 checksum mismatch for version ${targetVersion}: expected ${expected}, got ${sha256}`,
    )
  }

  return {
    version: targetVersion,
    data,
    sha256,
  }
}

export async function listInstalledVersions(
  baseDirOverride?: string,
): Promise<string[]> {
  const paths = getNativeInstallPaths(baseDirOverride)
  let entries: string[]
  try {
    entries = await readdir(paths.versionsDir)
  } catch {
    return []
  }

  return entries
    .filter(v => semver.valid(v) !== null)
    .sort((a, b) => semver.rcompare(a, b))
}

export interface RollbackInstalledVersionOptions {
  targetVersion?: string
  currentVersion?: string
  baseDirOverride?: string
}

export interface RollbackInstalledVersionResult {
  success: boolean
  activeVersion?: string
  launcherPath?: string
  message: string
}

async function detectLauncherVersion(
  launcherPath: string,
  installedVersions: readonly string[],
): Promise<string | undefined> {
  try {
    const linkTarget = await readlink(launcherPath)
    const normalized = linkTarget.replace(/\\/g, '/')
    for (const ver of installedVersions) {
      if (normalized.includes(`/versions/${ver}/`)) {
        return ver
      }
    }
  } catch {
    // Launcher may be a copied shim file on Windows without symlink privileges
  }
  return installedVersions[0]
}

export async function rollbackInstalledVersion(
  opts?: RollbackInstalledVersionOptions,
): Promise<RollbackInstalledVersionResult> {
  const paths = getNativeInstallPaths(opts?.baseDirOverride)
  const installed = await listInstalledVersions(opts?.baseDirOverride)
  if (installed.length === 0) {
    return {
      success: false,
      launcherPath: paths.launcherPath,
      message: 'No installed native versions found to roll back to.',
    }
  }

  const currentVersion =
    opts?.currentVersion ??
    (await detectLauncherVersion(paths.launcherPath, installed))

  let chosenVersion: string | undefined
  if (opts?.targetVersion) {
    const cleanTarget = semver.valid(opts.targetVersion) ?? opts.targetVersion
    if (!installed.includes(cleanTarget)) {
      return {
        success: false,
        launcherPath: paths.launcherPath,
        message: `Version ${opts.targetVersion} is not installed. Available versions: ${installed.join(', ')}`,
      }
    }
    chosenVersion = cleanTarget
  } else {
    chosenVersion =
      (currentVersion
        ? installed.find(v => semver.lt(v, currentVersion))
        : undefined) ?? installed.find(v => v !== currentVersion)

    if (!chosenVersion) {
      return {
        success: false,
        launcherPath: paths.launcherPath,
        message: 'No previous installed version available for rollback.',
      }
    }
  }

  const binaryName = process.platform === 'win32' ? 'claude.exe' : 'claude'
  const targetBinary = join(paths.versionsDir, chosenVersion, binaryName)
  try {
    await stat(targetBinary)
  } catch {
    return {
      success: false,
      launcherPath: paths.launcherPath,
      message: `Binary for version ${chosenVersion} is missing at ${targetBinary}.`,
    }
  }

  const lock = acquirePidUpgradeLock(paths.upgradeLockPath, {
    processName: 'copilot',
    version: chosenVersion,
  })
  if (!lock.acquired) {
    return {
      success: false,
      launcherPath: paths.launcherPath,
      message: `Another upgrade or rollback is currently in progress (PID ${lock.holder?.pid ?? 'unknown'}).`,
    }
  }

  try {
    await mkdir(dirname(paths.launcherPath), { recursive: true })
    await unlink(paths.launcherPath).catch(() => {})
    try {
      await symlink(targetBinary, paths.launcherPath)
    } catch {
      await copyFile(targetBinary, paths.launcherPath)
    }

    return {
      success: true,
      activeVersion: chosenVersion,
      launcherPath: paths.launcherPath,
      message: `Rolled back Copilot CLI to version ${chosenVersion}.`,
    }
  } finally {
    lock.release()
  }
}
