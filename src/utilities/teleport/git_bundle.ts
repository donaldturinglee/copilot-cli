import { copyFile, mkdtemp, readFile, rm, stat, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { uploadFile } from '../../services/api/files_api.js'
import { logForDebugging } from '../debug.js'
import { errorMessage } from '../errors.js'
import { execFileNoThrowWithCwd } from '../exec_file_no_throw.js'
import { findGitRoot } from '../git.js'
import type {
  CreateBundleResult,
  ExportedGitBundleResult,
  GitBundleTier,
  ReplayGitBundleResult,
} from './types.js'

export const DEFAULT_MAX_GIT_BUNDLE_BYTES = 100 * 1024 * 1024

export class GitBundleTooLargeError extends Error {
  readonly sizeBytes: number
  readonly maxBytes: number

  constructor(sizeBytes: number, maxBytes: number) {
    super(
      `Git bundle size (${(sizeBytes / 1024 / 1024).toFixed(1)} MB) exceeds maximum limit (${(maxBytes / 1024 / 1024).toFixed(1)} MB) even after single-commit downsampling`,
    )
    this.name = 'GitBundleTooLargeError'
    this.sizeBytes = sizeBytes
    this.maxBytes = maxBytes
  }
}

async function resolveGitCommonObjectsDir(repoPath: string): Promise<string> {
  const res = await execFileNoThrowWithCwd(
    'git',
    ['rev-parse', '--git-path', 'objects'],
    { cwd: repoPath },
  )
  if (res.code !== 0) {
    throw new Error(`Failed to locate git objects directory: ${res.stderr.trim()}`)
  }
  const raw = res.stdout.trim()
  if (raw.startsWith('/') || /^[A-Za-z]:[\\/]/.test(raw)) {
    return raw
  }
  return join(repoPath, raw)
}

async function resolveGitIndexPath(repoPath: string): Promise<string | null> {
  const res = await execFileNoThrowWithCwd(
    'git',
    ['rev-parse', '--git-path', 'index'],
    { cwd: repoPath },
  )
  if (res.code !== 0) {
    return null
  }
  const raw = res.stdout.trim()
  const fullPath =
    raw.startsWith('/') || /^[A-Za-z]:[\\/]/.test(raw)
      ? raw
      : join(repoPath, raw)
  try {
    await stat(fullPath)
    return fullPath
  } catch {
    return null
  }
}

async function captureUncommittedPatch(
  repoPath: string,
  workDir: string,
): Promise<string | null> {
  const statusRes = await execFileNoThrowWithCwd('git', ['status', '--porcelain'], {
    cwd: repoPath,
  })
  if (statusRes.code !== 0 || statusRes.stdout.trim().length === 0) {
    return null
  }

  const tempIndex = join(workDir, 'temp.index')
  const existingIndex = await resolveGitIndexPath(repoPath)
  if (existingIndex) {
    await copyFile(existingIndex, tempIndex)
  }

  const envWithIndex: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_INDEX_FILE: tempIndex,
  }

  const patchPath = join(workDir, 'uncommitted.patch')
  const addRes = await execFileNoThrowWithCwd('git', ['add', '-A'], {
    cwd: repoPath,
    env: envWithIndex,
  })
  if (addRes.code !== 0) {
    const fallbackDiff = await execFileNoThrowWithCwd(
      'git',
      ['diff', '--binary', `--output=${patchPath}`, 'HEAD'],
      { cwd: repoPath },
    )
    if (fallbackDiff.code === 0) {
      const s = await stat(patchPath).catch(() => null)
      if (s && s.size > 0) return patchPath
    }
    return null
  }

  const diffRes = await execFileNoThrowWithCwd(
    'git',
    ['diff', '--binary', '--cached', `--output=${patchPath}`, 'HEAD'],
    {
      cwd: repoPath,
      env: envWithIndex,
    },
  )
  await rm(tempIndex, { force: true }).catch(() => {})

  if (diffRes.code !== 0) {
    return null
  }
  const patchStat = await stat(patchPath).catch(() => null)
  if (!patchStat || patchStat.size === 0) {
    return null
  }

  return patchPath
}

async function initAlternateBareRepo(
  workDir: string,
  name: string,
  objectsDir: string,
): Promise<string> {
  const bareDir = join(workDir, name)
  const initRes = await execFileNoThrowWithCwd('git', ['init', '--bare', bareDir])
  if (initRes.code !== 0) {
    throw new Error(`git init --bare failed: ${initRes.stderr.trim()}`)
  }
  await execFileNoThrowWithCwd('git', ['config', 'commit.gpgsign', 'false'], {
    cwd: bareDir,
  })
  const alternatesPath = join(bareDir, 'objects', 'info', 'alternates')
  await writeFile(alternatesPath, `${objectsDir}\n`, 'utf8')
  return bareDir
}

async function getCommitTreeAndMessage(
  repoPath: string,
  commitSha: string,
): Promise<{ treeSha: string; subject: string }> {
  const res = await execFileNoThrowWithCwd(
    'git',
    ['show', '-s', '--format=%T%n%s', commitSha],
    { cwd: repoPath },
  )
  if (res.code !== 0) {
    throw new Error(`Failed to inspect commit ${commitSha}: ${res.stderr.trim()}`)
  }
  const lines = res.stdout.split(/\r?\n/)
  const treeSha = (lines[0] ?? '').trim()
  const subject = (lines[1] ?? '').trim() || `Snapshot ${commitSha.slice(0, 8)}`
  return { treeSha, subject }
}

async function createShallow30dBundle(
  repoPath: string,
  objectsDir: string,
  workDir: string,
  headSha: string,
  refName: string,
): Promise<{ bundlePath: string; sizeBytes: number; builtSha: string } | null> {
  const revListRes = await execFileNoThrowWithCwd(
    'git',
    ['rev-list', '--reverse', '--since=30.days', headSha],
    { cwd: repoPath },
  )
  if (revListRes.code !== 0) {
    return null
  }
  const commits = revListRes.stdout
    .split(/\r?\n/)
    .map(s => s.trim())
    .filter(Boolean)
  if (commits.length === 0) {
    return null
  }

  const bareDir = await initAlternateBareRepo(workDir, 'bare-30d', objectsDir)
  const commitEnv: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Copilot Teleport',
    GIT_AUTHOR_EMAIL: 'teleport@local',
    GIT_COMMITTER_NAME: 'Copilot Teleport',
    GIT_COMMITTER_EMAIL: 'teleport@local',
  }

  let prevSha: string | null = null
  const recentWindow = commits.slice(-250)
  for (const sha of recentWindow) {
    const { treeSha, subject } = await getCommitTreeAndMessage(repoPath, sha)
    const args = prevSha
      ? ['commit-tree', treeSha, '-p', prevSha, '-m', subject]
      : ['commit-tree', treeSha, '-m', subject]
    const ctRes = await execFileNoThrowWithCwd('git', args, {
      cwd: bareDir,
      env: commitEnv,
    })
    if (ctRes.code !== 0) {
      return null
    }
    prevSha = ctRes.stdout.trim()
  }

  if (!prevSha) {
    return null
  }

  await execFileNoThrowWithCwd('git', ['update-ref', refName, prevSha], {
    cwd: bareDir,
  })
  await execFileNoThrowWithCwd('git', ['symbolic-ref', 'HEAD', refName], {
    cwd: bareDir,
  })

  const bundlePath = join(workDir, 'repo-shallow-30d.bundle')
  const bundleRes = await execFileNoThrowWithCwd(
    'git',
    ['bundle', 'create', bundlePath, 'HEAD', refName],
    { cwd: bareDir },
  )
  if (bundleRes.code !== 0) {
    return null
  }
  const bundleStat = await stat(bundlePath)
  return { bundlePath, sizeBytes: bundleStat.size, builtSha: prevSha }
}

async function createSingleCommitBundle(
  repoPath: string,
  objectsDir: string,
  workDir: string,
  headSha: string,
  refName: string,
): Promise<{ bundlePath: string; sizeBytes: number; builtSha: string }> {
  const bareDir = await initAlternateBareRepo(workDir, 'bare-depth1', objectsDir)
  const { treeSha, subject } = await getCommitTreeAndMessage(repoPath, headSha)
  const commitEnv: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Copilot Teleport',
    GIT_AUTHOR_EMAIL: 'teleport@local',
    GIT_COMMITTER_NAME: 'Copilot Teleport',
    GIT_COMMITTER_EMAIL: 'teleport@local',
  }
  const ctRes = await execFileNoThrowWithCwd(
    'git',
    ['commit-tree', treeSha, '-m', subject],
    { cwd: bareDir, env: commitEnv },
  )
  if (ctRes.code !== 0) {
    throw new Error(`Single-commit fallback failed: ${ctRes.stderr.trim()}`)
  }
  const singleSha = ctRes.stdout.trim()
  await execFileNoThrowWithCwd('git', ['update-ref', refName, singleSha], {
    cwd: bareDir,
  })
  await execFileNoThrowWithCwd('git', ['symbolic-ref', 'HEAD', refName], {
    cwd: bareDir,
  })

  const bundlePath = join(workDir, 'repo-depth1.bundle')
  const bundleRes = await execFileNoThrowWithCwd(
    'git',
    ['bundle', 'create', bundlePath, 'HEAD', refName],
    { cwd: bareDir },
  )
  if (bundleRes.code !== 0) {
    throw new Error(`Single-commit git bundle failed: ${bundleRes.stderr.trim()}`)
  }
  const bundleStat = await stat(bundlePath)
  return { bundlePath, sizeBytes: bundleStat.size, builtSha: singleSha }
}

/**
 * Exports a Git repository using 100MB tiered downsampling:
 * 1. Full `HEAD` bundle + uncommitted binary diff patch;
 * 2. `--since=30.days` shallow grafted bundle if > `maxBytes`;
 * 3. Single-commit (`--depth=1` root snapshot) fallback if still > `maxBytes`.
 */
export async function exportTieredGitBundle(
  repoPath: string,
  options?: {
    maxBytes?: number
    tempDir?: string
    forceTier?: GitBundleTier
  },
): Promise<ExportedGitBundleResult> {
  const maxBytes = options?.maxBytes ?? DEFAULT_MAX_GIT_BUNDLE_BYTES
  const headRes = await execFileNoThrowWithCwd('git', ['rev-parse', 'HEAD'], {
    cwd: repoPath,
  })
  if (headRes.code !== 0 || !headRes.stdout.trim()) {
    throw new Error(
      `Repository at ${repoPath} has no commits: ${headRes.stderr.trim()}`,
    )
  }
  const headSha = headRes.stdout.trim()

  const branchRes = await execFileNoThrowWithCwd(
    'git',
    ['rev-parse', '--abbrev-ref', 'HEAD'],
    { cwd: repoPath },
  )
  const rawBranch = branchRes.code === 0 ? branchRes.stdout.trim() : 'HEAD'
  const branchName = rawBranch && rawBranch !== 'HEAD' ? rawBranch : null
  const targetRefName = `refs/heads/${branchName ?? 'teleport-snapshot'}`

  const workDir = await mkdtemp(
    join(options?.tempDir ?? tmpdir(), 'copilot-git-bundle-'),
  )
  const cleanup = async (): Promise<void> => {
    await rm(workDir, { recursive: true, force: true }).catch(() => {})
  }

  try {
    const diffPatchPath = await captureUncommittedPatch(repoPath, workDir)
    const objectsDir = await resolveGitCommonObjectsDir(repoPath)

    if (!options?.forceTier || options.forceTier === 'full') {
      const bareFull = await initAlternateBareRepo(
        workDir,
        'bare-full',
        objectsDir,
      )
      await execFileNoThrowWithCwd('git', ['update-ref', targetRefName, headSha], {
        cwd: bareFull,
      })
      await execFileNoThrowWithCwd('git', ['symbolic-ref', 'HEAD', targetRefName], {
        cwd: bareFull,
      })
      const fullBundlePath = join(workDir, 'repo-full.bundle')
      const fullRes = await execFileNoThrowWithCwd(
        'git',
        ['bundle', 'create', fullBundlePath, 'HEAD', targetRefName],
        { cwd: bareFull },
      )
      if (fullRes.code === 0) {
        const fullStat = await stat(fullBundlePath)
        if (fullStat.size <= maxBytes && options?.forceTier !== 'shallow_30d') {
          return {
            bundlePath: fullBundlePath,
            diffPatchPath,
            tier: 'full',
            sizeBytes: fullStat.size,
            headSha,
            branchName,
            cleanup,
          }
        }
        logForDebugging(
          `Full git bundle (${fullStat.size} bytes) exceeds maxBytes (${maxBytes}); downsampling to --since=30.days`,
        )
      }
    }

    if (options?.forceTier !== 'single_commit') {
      const shallow = await createShallow30dBundle(
        repoPath,
        objectsDir,
        workDir,
        headSha,
        targetRefName,
      )
      if (shallow && shallow.sizeBytes <= maxBytes) {
        return {
          bundlePath: shallow.bundlePath,
          diffPatchPath,
          tier: 'shallow_30d',
          sizeBytes: shallow.sizeBytes,
          headSha: shallow.builtSha,
          branchName,
          cleanup,
        }
      }
    }

    const single = await createSingleCommitBundle(
      repoPath,
      objectsDir,
      workDir,
      headSha,
      targetRefName,
    )
    if (single.sizeBytes > maxBytes) {
      throw new GitBundleTooLargeError(single.sizeBytes, maxBytes)
    }

    return {
      bundlePath: single.bundlePath,
      diffPatchPath,
      tier: 'single_commit',
      sizeBytes: single.sizeBytes,
      headSha: single.builtSha,
      branchName,
      cleanup,
    }
  } catch (err) {
    await cleanup()
    throw err
  }
}

/**
 * Replays an exported Git bundle (and optional uncommitted binary diff patch)
 * cleanly into a target directory.
 */
export async function replayGitBundle(
  bundlePath: string,
  targetDir: string,
  options?: {
    diffPatchPath?: string | null
    branchName?: string | null
  },
): Promise<ReplayGitBundleResult> {
  const initRes = await execFileNoThrowWithCwd('git', ['init', targetDir])
  if (initRes.code !== 0) {
    throw new Error(`Failed to initialize target repository: ${initRes.stderr.trim()}`)
  }

  await execFileNoThrowWithCwd('git', ['config', 'commit.gpgsign', 'false'], {
    cwd: targetDir,
  })

  const listHeads = await execFileNoThrowWithCwd(
    'git',
    ['bundle', 'list-heads', bundlePath],
    { cwd: targetDir },
  )
  if (listHeads.code !== 0) {
    throw new Error(`Invalid git bundle: ${listHeads.stderr.trim()}`)
  }

  let detectedBranch: string | null = options?.branchName ?? null
  if (!detectedBranch) {
    for (const line of listHeads.stdout.split(/\r?\n/)) {
      const parts = line.trim().split(/\s+/)
      const ref = parts[1]
      if (ref && ref.startsWith('refs/heads/')) {
        detectedBranch = ref.slice('refs/heads/'.length)
        break
      }
    }
  }

  const branchToCheckout = detectedBranch ?? 'teleport-snapshot'
  const fetchRes = await execFileNoThrowWithCwd(
    'git',
    [
      'fetch',
      '--no-tags',
      bundlePath,
      `+refs/heads/${branchToCheckout}:refs/heads/${branchToCheckout}`,
    ],
    { cwd: targetDir },
  )
  if (fetchRes.code !== 0) {
    const fallbackFetch = await execFileNoThrowWithCwd(
      'git',
      ['fetch', '--no-tags', bundlePath, 'HEAD'],
      { cwd: targetDir },
    )
    if (fallbackFetch.code !== 0) {
      throw new Error(`Failed to fetch from bundle: ${fallbackFetch.stderr.trim()}`)
    }
    const checkoutDetached = await execFileNoThrowWithCwd(
      'git',
      ['checkout', '-f', 'FETCH_HEAD'],
      { cwd: targetDir },
    )
    if (checkoutDetached.code !== 0) {
      throw new Error(`Failed to checkout FETCH_HEAD: ${checkoutDetached.stderr.trim()}`)
    }
  } else {
    const checkoutRes = await execFileNoThrowWithCwd(
      'git',
      ['checkout', '-B', branchToCheckout, `refs/heads/${branchToCheckout}`],
      { cwd: targetDir },
    )
    if (checkoutRes.code !== 0) {
      throw new Error(`Failed to checkout ${branchToCheckout}: ${checkoutRes.stderr.trim()}`)
    }
  }

  let appliedUncommittedPatch = false
  if (options?.diffPatchPath) {
    const patchBytes = await readFile(options.diffPatchPath)
    if (patchBytes.byteLength > 0) {
      const applyRes = await execFileNoThrowWithCwd(
        'git',
        ['apply', '--binary', '--whitespace=nowarn', options.diffPatchPath],
        { cwd: targetDir },
      )
      if (applyRes.code !== 0) {
        throw new Error(
          `Failed to apply uncommitted diff patch: ${applyRes.stderr.trim()}`,
        )
      }
      appliedUncommittedPatch = true
    }
  }

  const revParse = await execFileNoThrowWithCwd('git', ['rev-parse', 'HEAD'], {
    cwd: targetDir,
  })
  const headSha = revParse.stdout.trim()

  return {
    headSha,
    branchName: detectedBranch,
    appliedUncommittedPatch,
  }
}

/**
 * Exports a tiered Git bundle (including WIP tracked/untracked state committed
 * onto a temporary ref when uploading a single bundle file to CCR) and uploads
 * it via the Files API.
 */
export async function createAndUploadGitBundle(
  repoRoot?: string,
  signal?: AbortSignal,
  options?: { maxBytes?: number },
): Promise<CreateBundleResult> {
  const root = repoRoot ?? findGitRoot(process.cwd())
  if (!root) {
    return { success: false, error: 'Not inside a git repository' }
  }

  try {
    const exported = await exportTieredGitBundle(root, {
      maxBytes: options?.maxBytes,
    })
    try {
      const metadata = await uploadFile(exported.bundlePath, {
        filename: `repo-${exported.headSha.slice(0, 8)}.bundle`,
        signal,
      })
      return {
        success: true,
        fileId: metadata.id,
        branchName: exported.branchName ?? 'HEAD',
        commitSha: exported.headSha,
        hasUncommittedChanges: exported.diffPatchPath !== null,
        tier: exported.tier,
        sizeBytes: exported.sizeBytes,
      }
    } finally {
      await exported.cleanup()
    }
  } catch (err) {
    const msg = errorMessage(err)
    logForDebugging(`createAndUploadGitBundle failed: ${msg}`, {
      level: 'error',
    })
    return { success: false, error: msg }
  }
}
