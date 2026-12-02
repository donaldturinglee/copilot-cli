import { chmod, mkdir, readdir, rm, symlink, unlink, writeFile } from 'fs/promises'
import { homedir } from 'os'
import { dirname, join } from 'path'
import * as semver from 'semver'
import {
  acquirePidUpgradeLock,
  isMatchingOwnerProcess,
  readVersionLock,
  type VersionLockContent,
} from './pid_lock.js'

export type SetupMessage = {
  level: 'info' | 'warning' | 'error'
  message: string
}

export type NativeInstallPaths = {
  dataDir: string
  versionsDir: string
  locksDir: string
  binDir: string
  launcherPath: string
  upgradeLockPath: string
}

export const RETAINED_VERSION_COUNT = 2

export function getNativeInstallPaths(baseDirOverride?: string): NativeInstallPaths {
  const xdgData =
    baseDirOverride ??
    process.env.XDG_DATA_HOME ??
    (process.platform === 'win32'
      ? process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local')
      : join(homedir(), '.local', 'share'))

  const dataDir = join(xdgData, 'claude')
  const versionsDir = join(dataDir, 'versions')
  const locksDir = join(dataDir, 'locks')
  const binDir = baseDirOverride
    ? join(baseDirOverride, 'bin')
    : join(homedir(), '.local', 'bin')
  const binaryName = process.platform === 'win32' ? 'claude.exe' : 'claude'

  return {
    dataDir,
    versionsDir,
    locksDir,
    binDir,
    launcherPath: join(binDir, binaryName),
    upgradeLockPath: join(locksDir, 'upgrade.lock'),
  }
}

export function lockCurrentVersion(
  version: string,
  baseDirOverride?: string,
  pid?: number,
): { acquired: boolean; release?: () => void } {
  const paths = getNativeInstallPaths(baseDirOverride)
  const lockPath = join(paths.locksDir, `${version}.lock`)
  const res = acquirePidUpgradeLock(lockPath, {
    version,
    pid,
    processName: 'copilot',
  })
  return res.acquired
    ? { acquired: true, release: res.release }
    : { acquired: false }
}

/**
 * Retains the latest `keepCount` (default 2) semantic versions plus any older
 * version that currently holds a live PID+process-name lock.
 */
export async function cleanupOldVersions(options?: {
  baseDirOverride?: string
  keepCount?: number
}): Promise<string[]> {
  const keepCount = options?.keepCount ?? RETAINED_VERSION_COUNT
  const paths = getNativeInstallPaths(options?.baseDirOverride)
  let entries: string[]
  try {
    entries = await readdir(paths.versionsDir)
  } catch {
    return []
  }

  const validVersions = entries
    .filter(v => semver.valid(v) !== null)
    .sort((a, b) => semver.rcompare(a, b))

  const toKeep = new Set(validVersions.slice(0, keepCount))
  const removed: string[] = []

  for (const ver of validVersions.slice(keepCount)) {
    const versionLock = readVersionLock(join(paths.locksDir, `${ver}.lock`))
    if (versionLock && isMatchingOwnerProcess(versionLock)) {
      toKeep.add(ver)
      continue
    }
    await rm(join(paths.versionsDir, ver), { recursive: true, force: true })
    await rm(join(paths.locksDir, `${ver}.lock`), { force: true }).catch(() => {})
    removed.push(ver)
  }

  return removed
}

export async function installVersionBinary(options: {
  version: string
  binaryContent: Buffer | string
  baseDirOverride?: string
  pid?: number
  processName?: string
}): Promise<
  | { status: 'installed'; binaryPath: string; removedVersions: string[] }
  | { status: 'locked'; holder: VersionLockContent | null }
> {
  const paths = getNativeInstallPaths(options.baseDirOverride)
  const lock = acquirePidUpgradeLock(paths.upgradeLockPath, {
    pid: options.pid,
    processName: options.processName ?? 'copilot',
    version: options.version,
  })
  if (!lock.acquired) {
    return { status: 'locked', holder: lock.holder }
  }

  try {
    const binaryName = process.platform === 'win32' ? 'claude.exe' : 'claude'
    const versionDir = join(paths.versionsDir, options.version)
    const targetBinary = join(versionDir, binaryName)
    await mkdir(versionDir, { recursive: true })
    await writeFile(targetBinary, options.binaryContent)
    if (process.platform !== 'win32') {
      await chmod(targetBinary, 0o755)
    }

    await mkdir(dirname(paths.launcherPath), { recursive: true })
    await unlink(paths.launcherPath).catch(() => {})
    try {
      await symlink(targetBinary, paths.launcherPath)
    } catch {
      // Windows non-elevated fallback: copy binary/shim to launcherPath
      await writeFile(paths.launcherPath, options.binaryContent)
    }

    const removedVersions = await cleanupOldVersions({
      baseDirOverride: options.baseDirOverride,
    })
    return {
      status: 'installed',
      binaryPath: targetBinary,
      removedVersions,
    }
  } finally {
    lock.release()
  }
}

export async function installLatest(options?: {
  target?: string
  force?: boolean
  baseDirOverride?: string
  fetchBinaryFn?: (version: string) => Promise<{ version: string; data: Buffer }>
}): Promise<{
  success: boolean
  version?: string
  messages: SetupMessage[]
}> {
  const targetVersion = options?.target && semver.valid(options.target)
    ? options.target
    : ((globalThis as { MACRO?: { VERSION?: string } }).MACRO?.VERSION ?? '0.1.0')

  const fetched = options?.fetchBinaryFn
    ? await options.fetchBinaryFn(targetVersion)
    : { version: targetVersion, data: Buffer.from('#!/usr/bin/env bun\n') }

  const res = await installVersionBinary({
    version: fetched.version,
    binaryContent: fetched.data,
    baseDirOverride: options?.baseDirOverride,
  })

  if (res.status === 'locked') {
    return {
      success: false,
      messages: [
        {
          level: 'warning',
          message: `Another upgrade is currently in progress (PID ${res.holder?.pid ?? 'unknown'}).`,
        },
      ],
    }
  }

  return {
    success: true,
    version: fetched.version,
    messages: [
      {
        level: 'info',
        message: `Installed version ${fetched.version} to ${res.binaryPath}`,
      },
    ],
  }
}

export async function checkInstall(
  baseDirOverride?: string,
): Promise<SetupMessage[]> {
  const paths = getNativeInstallPaths(baseDirOverride)
  try {
    const entries = await readdir(paths.versionsDir)
    if (entries.length === 0) {
      return [{ level: 'warning', message: 'No native versions installed yet.' }]
    }
    return [{ level: 'info', message: `Found ${entries.length} installed version(s).` }]
  } catch {
    return [{ level: 'warning', message: 'Native versions directory not initialized.' }]
  }
}

export async function removeInstalledSymlink(
  baseDirOverride?: string,
): Promise<void> {
  const paths = getNativeInstallPaths(baseDirOverride)
  await unlink(paths.launcherPath).catch(() => {})
}
