/**
 * Isolated tmux socket management (`claude-<PID>`) so tool-executed tmux
 * commands never interfere with the user's own tmux server.
 */

import { posix } from 'path'
import { registerCleanup } from './cleanup_registry.js'
import { logForDebugging } from './debug.js'
import { toError } from './errors.js'
import { execFileNoThrow } from './exec_file_no_throw.js'
import { logError } from './log.js'
import { getPlatform } from './platform.js'

const TMUX_COMMAND = 'tmux'
const CLAUDE_SOCKET_PREFIX = 'copilot'

export type TmuxSocketCommandRunner = (
  command: string,
  args: string[],
  opts?: { useCwd?: boolean },
) => Promise<{ stdout: string; stderr: string; code: number }>

let customCommandRunner: TmuxSocketCommandRunner | null = null

export function setTmuxSocketCommandRunnerForTesting(
  runner: TmuxSocketCommandRunner | null,
): void {
  customCommandRunner = runner
}

async function execTmux(
  args: string[],
  opts?: { useCwd?: boolean },
): Promise<{ stdout: string; stderr: string; code: number }> {
  if (customCommandRunner) {
    return customCommandRunner(TMUX_COMMAND, args, opts)
  }
  if (getPlatform() === 'windows') {
    const result = await execFileNoThrow('wsl', ['-e', TMUX_COMMAND, ...args], {
      env: { ...process.env, WSL_UTF8: '1' },
      ...opts,
    })
    return {
      stdout: result.stdout || '',
      stderr: result.stderr || '',
      code: result.code || 0,
    }
  }
  const result = await execFileNoThrow(TMUX_COMMAND, args, opts)
  return {
    stdout: result.stdout || '',
    stderr: result.stderr || '',
    code: result.code || 0,
  }
}

let socketName: string | null = null
let socketPath: string | null = null
let serverPid: number | null = null
let isInitializing = false
let initPromise: Promise<void> | null = null
let tmuxAvailabilityChecked = false
let tmuxAvailable = false
let tmuxToolUsed = false

export function getClaudeSocketName(): string {
  if (!socketName) {
    socketName = `${CLAUDE_SOCKET_PREFIX}-${process.pid}`
  }
  return socketName
}

export function getClaudeSocketPath(): string | null {
  return socketPath
}

export function setClaudeSocketInfo(path: string, pid: number): void {
  socketPath = path
  serverPid = pid
}

export function isSocketInitialized(): boolean {
  return socketPath !== null && serverPid !== null
}

export function getClaudeTmuxEnv(): string | null {
  if (!socketPath || serverPid === null) {
    return null
  }
  return `${socketPath},${serverPid},0`
}

export async function checkTmuxAvailable(): Promise<boolean> {
  if (!tmuxAvailabilityChecked) {
    const result = customCommandRunner
      ? await customCommandRunner(TMUX_COMMAND, ['-V'], { useCwd: false })
      : getPlatform() === 'windows'
        ? await execFileNoThrow('wsl', ['-e', TMUX_COMMAND, '-V'], {
            env: { ...process.env, WSL_UTF8: '1' },
            useCwd: false,
          })
        : await execFileNoThrow('which', [TMUX_COMMAND], {
            useCwd: false,
          })
    tmuxAvailable = result.code === 0
    if (!tmuxAvailable) {
      logForDebugging(
        '[Socket] tmux is not installed. Tmux pane isolation will not be available.',
      )
    }
    tmuxAvailabilityChecked = true
  }
  return tmuxAvailable
}

export function isTmuxAvailable(): boolean {
  return tmuxAvailabilityChecked && tmuxAvailable
}

export function markTmuxToolUsed(): void {
  tmuxToolUsed = true
}

export function hasTmuxToolBeenUsed(): boolean {
  return tmuxToolUsed
}

export async function ensureSocketInitialized(): Promise<void> {
  if (isSocketInitialized()) {
    return
  }

  const available = await checkTmuxAvailable()
  if (!available) {
    return
  }

  if (isInitializing && initPromise) {
    try {
      await initPromise
    } catch {
      // Handled by initial caller
    }
    return
  }

  isInitializing = true
  initPromise = doInitialize()

  try {
    await initPromise
  } catch (error) {
    const err = toError(error)
    logError(err)
    logForDebugging(
      `[Socket] Failed to initialize tmux socket: ${err.message}. Tmux isolation will be disabled.`,
    )
  } finally {
    isInitializing = false
  }
}

async function killTmuxServer(): Promise<void> {
  const socket = getClaudeSocketName()
  logForDebugging(`[Socket] Killing tmux server for socket: ${socket}`)
  await execTmux(['-L', socket, 'kill-server'])
}

async function doInitialize(): Promise<void> {
  const socket = getClaudeSocketName()

  const result = await execTmux([
    '-L',
    socket,
    'new-session',
    '-d',
    '-s',
    'base',
    '-e',
    'CLAUDE_CODE_SKIP_PROMPT_HISTORY=true',
    ...(getPlatform() === 'windows'
      ? ['-e', 'WSL_INTEROP=/run/WSL/1_interop']
      : []),
  ])

  if (result.code !== 0) {
    const checkResult = await execTmux([
      '-L',
      socket,
      'has-session',
      '-t',
      'base',
    ])
    if (checkResult.code !== 0) {
      throw new Error(
        `Failed to create tmux session on socket ${socket}: ${result.stderr}`,
      )
    }
  }

  registerCleanup(killTmuxServer)

  await execTmux([
    '-L',
    socket,
    'set-environment',
    '-g',
    'CLAUDE_CODE_SKIP_PROMPT_HISTORY',
    'true',
  ])

  if (getPlatform() === 'windows') {
    await execTmux([
      '-L',
      socket,
      'set-environment',
      '-g',
      'WSL_INTEROP',
      '/run/WSL/1_interop',
    ])
  }

  const infoResult = await execTmux([
    '-L',
    socket,
    'display-message',
    '-p',
    '#{socket_path},#{pid}',
  ])

  if (infoResult.code === 0) {
    const [path, pidStr] = infoResult.stdout.trim().split(',')
    if (path && pidStr) {
      const pid = Number.parseInt(pidStr, 10)
      if (!Number.isNaN(pid)) {
        setClaudeSocketInfo(path, pid)
        return
      }
    }
  }

  const uid = process.getuid?.() ?? 0
  const baseTmpDir = process.env.TMPDIR || '/tmp'
  const fallbackPath = posix.join(baseTmpDir, `tmux-${uid}`, socket)

  const pidResult = await execTmux([
    '-L',
    socket,
    'display-message',
    '-p',
    '#{pid}',
  ])

  if (pidResult.code === 0) {
    const pid = Number.parseInt(pidResult.stdout.trim(), 10)
    if (!Number.isNaN(pid)) {
      setClaudeSocketInfo(fallbackPath, pid)
      return
    }
  }

  throw new Error(
    `Failed to get socket info for ${socket}: primary="${infoResult.stderr}", fallback="${pidResult.stderr}"`,
  )
}

export function resetSocketState(): void {
  socketName = null
  socketPath = null
  serverPid = null
  isInitializing = false
  initPromise = null
  tmuxAvailabilityChecked = false
  tmuxAvailable = false
  tmuxToolUsed = false
}
