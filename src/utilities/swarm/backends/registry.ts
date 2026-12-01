/**
 * Backend detection, caching, and uniform `TeammateExecutor` resolution across:
 * - `InProcessBackend` (`in-process`)
 * - `TmuxBackend` (`tmux`)
 * - `ITermBackend` (`iterm2`)
 */

import { isAgentSwarmsEnabled } from '../../agent_swarms_enabled.js'
import { logForDebugging } from '../../debug.js'
import { isTeammate } from '../../teammate.js'
import type { ToolUseContext } from '../../../tool.js'
import {
  isInITerm2,
  isInsideTmux,
  isIt2CliAvailable,
  isTmuxAvailable,
  resetDetectionCache,
} from './detection.js'
import {
  createInProcessBackend,
  type InProcessBackend,
} from './in_process_backend.js'
import {
  getPreferTmuxOverIterm2,
  isIt2SetupComplete,
} from './it2_setup.js'
import { createPaneBackendExecutor } from './pane_backend_executor.js'
import {
  captureTeammateModeSnapshot,
  getTeammateModeFromSnapshot,
  type TeammateMode,
} from './teammate_mode_snapshot.js'
import type {
  BackendDetectionResult,
  PaneBackend,
  PaneBackendType,
  TeammateExecutor,
} from './types.js'

export type PaneBackendFactory = () => PaneBackend

let tmuxBackendFactory: PaneBackendFactory | null = null
let itermBackendFactory: PaneBackendFactory | null = null

let cachedPaneBackend: PaneBackend | null = null
let cachedDetectionResult: BackendDetectionResult | null = null
let inProcessFallbackActive = false
let sharedInProcessBackend: InProcessBackend | null = null

export function registerTmuxBackend(factory: PaneBackendFactory): void {
  tmuxBackendFactory = factory
}

export function registerITermBackend(factory: PaneBackendFactory): void {
  itermBackendFactory = factory
}

export async function ensureBackendsRegistered(): Promise<void> {
  if (!tmuxBackendFactory) {
    await import('./tmux_backend.js')
  }
  if (!itermBackendFactory) {
    await import('./iterm_backend.js')
  }
}

export function getBackendByType(type: PaneBackendType): PaneBackend {
  if (type === 'tmux') {
    if (!tmuxBackendFactory) {
      throw new Error(
        'TmuxBackend is not registered yet; call ensureBackendsRegistered() first.',
      )
    }
    return tmuxBackendFactory()
  }
  if (!itermBackendFactory) {
    throw new Error(
      'ITermBackend is not registered yet; call ensureBackendsRegistered() first.',
    )
  }
  return itermBackendFactory()
}

export function markInProcessFallback(): void {
  inProcessFallbackActive = true
  cachedPaneBackend = null
  cachedDetectionResult = null
  logForDebugging('[BackendRegistry] Switched session to in-process fallback')
}

export function isInProcessEnabled(): boolean {
  if (!isAgentSwarmsEnabled()) {
    return false
  }
  if (inProcessFallbackActive) {
    return true
  }
  captureTeammateModeSnapshot()
  const mode = getTeammateModeFromSnapshot()
  if (mode === 'in-process') {
    return true
  }
  if (mode === 'tmux') {
    return false
  }
  // In 'auto' mode: if already a teammate, stay in-process; if inside tmux, use panes; otherwise default to in-process unless pane backend was explicitly detected
  if (isTeammate()) {
    return true
  }
  if (cachedDetectionResult) {
    return false
  }
  return !Boolean(process.env.TMUX)
}

export function getResolvedTeammateMode(): 'in-process' | 'tmux' | 'auto' {
  if (inProcessFallbackActive) {
    return 'in-process'
  }
  captureTeammateModeSnapshot()
  const mode: TeammateMode = getTeammateModeFromSnapshot()
  if (mode === 'in-process' || mode === 'tmux') {
    return mode
  }
  if (cachedDetectionResult) {
    return 'tmux'
  }
  if (process.env.TMUX) {
    return 'tmux'
  }
  return 'in-process'
}

export async function detectAndGetBackend(): Promise<BackendDetectionResult> {
  if (cachedDetectionResult) {
    return cachedDetectionResult
  }

  await ensureBackendsRegistered()
  captureTeammateModeSnapshot()
  const mode = getTeammateModeFromSnapshot()

  // 1. Inside tmux always wins (native panes inside existing tmux window)
  if (await isInsideTmux()) {
    const backend = getBackendByType('tmux')
    cachedPaneBackend = backend
    cachedDetectionResult = {
      backend,
      isNative: true,
    }
    return cachedDetectionResult
  }

  // 2. Inside iTerm2 (unless user prefers external tmux)
  if (isInITerm2() && !getPreferTmuxOverIterm2()) {
    const it2Ready = await isIt2CliAvailable()
    if (it2Ready) {
      const backend = getBackendByType('iterm2')
      cachedPaneBackend = backend
      cachedDetectionResult = {
        backend,
        isNative: true,
      }
      return cachedDetectionResult
    }

    // Check if tmux is available when it2 isn't installed
    const tmuxReady = await isTmuxAvailable()
    if (mode === 'tmux' && !isIt2SetupComplete()) {
      const backend = getBackendByType('iterm2')
      cachedPaneBackend = backend
      cachedDetectionResult = {
        backend,
        isNative: true,
        needsIt2Setup: true,
      }
      return cachedDetectionResult
    }
    if (tmuxReady) {
      const backend = getBackendByType('tmux')
      cachedPaneBackend = backend
      cachedDetectionResult = {
        backend,
        isNative: false,
      }
      return cachedDetectionResult
    }

    // Needs it2 setup inside iTerm2 when neither it2 nor tmux is ready
    const backend = getBackendByType('iterm2')
    cachedPaneBackend = backend
    cachedDetectionResult = {
      backend,
      isNative: true,
      needsIt2Setup: true,
    }
    return cachedDetectionResult
  }

  // 3. External tmux session if tmux binary is installed
  if (await isTmuxAvailable()) {
    const backend = getBackendByType('tmux')
    cachedPaneBackend = backend
    cachedDetectionResult = {
      backend,
      isNative: false,
    }
    return cachedDetectionResult
  }

  // 4. Explicit `--teammate-mode tmux` with no pane multiplexer available -> actionable error
  if (mode === 'tmux') {
    throw new Error(
      'Teammate mode "tmux" requires tmux or iTerm2 (`it2`), neither of which is available on PATH. Install tmux or use `--teammate-mode in-process`.',
    )
  }

  // 5. Mark fallback to in-process and throw sentinel or let caller inspect `isInProcessEnabled()`
  markInProcessFallback()
  throw new Error(
    'No terminal pane backend (tmux or iTerm2) available; falling back to in-process teammates.',
  )
}

export function getCachedBackend(): PaneBackend | null {
  return cachedPaneBackend
}

export function getCachedDetectionResult(): BackendDetectionResult | null {
  return cachedDetectionResult
}

export function getInProcessBackend(
  toolUseContext?: ToolUseContext,
): InProcessBackend {
  if (!sharedInProcessBackend) {
    sharedInProcessBackend = createInProcessBackend({ toolUseContext })
  } else if (toolUseContext) {
    sharedInProcessBackend.setContext(toolUseContext)
  }
  return sharedInProcessBackend
}

export async function getTeammateExecutor(
  toolUseContext?: ToolUseContext,
): Promise<TeammateExecutor> {
  if (isInProcessEnabled()) {
    return getInProcessBackend(toolUseContext)
  }

  try {
    const detection = await detectAndGetBackend()
    return createPaneBackendExecutor(detection.backend)
  } catch (error) {
    captureTeammateModeSnapshot()
    if (getTeammateModeFromSnapshot() === 'tmux') {
      throw error
    }
    markInProcessFallback()
    return getInProcessBackend(toolUseContext)
  }
}

export function resetBackendDetection(): void {
  cachedPaneBackend = null
  cachedDetectionResult = null
  inProcessFallbackActive = false
  sharedInProcessBackend = null
  resetDetectionCache()
}
