import chalk from 'chalk'
import { setCwdState, switchSession } from './bootstrap/state.js'
import { getAutoMemEntrypoint } from './memdir/paths.js'
import { getTeamMemEntrypoint } from './memdir/team_mem_paths.js'
import { logEvent } from './services/analytics/index.js'
import { initAutoDream } from './services/auto_dream/auto_dream.js'
import { initExtractMemories } from './services/extract_memories/extract_memories.js'
import { initSessionMemory } from './services/session_memory/session_memory.js'
import { asSessionId } from './types/ids.js'
import type { PermissionMode } from './types/permissions.js'
import { registerClaudeMdMemoryProviders } from './utilities/claudemd.js'
import {
  getCurrentProjectConfig,
  registerMemoryPathProviders,
} from './utilities/config.js'
import { logForDiagnosticsNoPii } from './utilities/diag_logs.js'
import { isBareMode, isEnvTruthy } from './utilities/env_utils.js'
import { ensurePhase4HooksBootstrapped } from './utilities/hooks/bootstrap_hooks.js'
import { captureHooksConfigSnapshot } from './utilities/hooks/hooks_config_snapshot.js'

export type SetupHooks = {
  initSinks?: () => void
  onSetupNonBare?: (context: {
    cwd: string
    worktreeEnabled: boolean
    worktreeName?: string
    tmuxEnabled: boolean
    worktreePrNumber?: number
    messagingSocketPath?: string
  }) => Promise<void>
}

let setupHooks: SetupHooks = {}

export function registerSetupHooks(hooks: Partial<SetupHooks>): void {
  setupHooks = { ...setupHooks, ...hooks }
}

function checkNodeVersion(): void {
  const majorMatch = process.version.match(/^v(\d+)\./)
  const majorVersion = majorMatch ? parseInt(majorMatch[1]!, 10) : 0
  if (!majorMatch || majorVersion < 18) {
    console.error(
      chalk.bold.red(
        'Error: Copilot CLI requires Node.js version 18 or higher.',
      ),
    )
    process.exit(1)
  }
}

function checkRootBypassPermissionsSafety(
  permissionMode: PermissionMode,
  allowDangerouslySkipPermissions: boolean,
): void {
  if (
    permissionMode !== 'bypassPermissions' &&
    !allowDangerouslySkipPermissions
  ) {
    return
  }

  if (
    process.platform !== 'win32' &&
    typeof process.getuid === 'function' &&
    process.getuid() === 0 &&
    process.env.IS_SANDBOX !== '1' &&
    !isEnvTruthy(process.env.COPILOT_CLI_BUBBLEWRAP)
  ) {
    process.stderr.write(
      '--dangerously-skip-permissions cannot be used with root/sudo privileges for security reasons\n',
    )
    process.exit(1)
  }
}

/**
 * Shared environment and session setup executed before headless or interactive
 * dispatch. Validates Node runtime, session ID, CWD, and bypass-permission guards.
 */
export async function setup(
  cwd: string,
  permissionMode: PermissionMode,
  allowDangerouslySkipPermissions: boolean,
  worktreeEnabled: boolean,
  worktreeName: string | undefined,
  tmuxEnabled: boolean,
  customSessionId?: string | null,
  worktreePrNumber?: number,
  messagingSocketPath?: string,
): Promise<void> {
  logForDiagnosticsNoPii('info', 'setup_started')
  checkNodeVersion()

  if (customSessionId) {
    switchSession(asSessionId(customSessionId))
  }

  setCwdState(cwd)
  registerClaudeMdMemoryProviders({
    getAutoMemEntrypoint,
    getTeamMemEntrypoint,
  })
  registerMemoryPathProviders({
    getAutoMemEntrypoint,
    getTeamMemEntrypoint,
  })
  ensurePhase4HooksBootstrapped()
  captureHooksConfigSnapshot()

  if (!isBareMode()) {
    initSessionMemory()
    initExtractMemories()
    initAutoDream()
    if (setupHooks.onSetupNonBare) {
      await setupHooks.onSetupNonBare({
        cwd,
        worktreeEnabled,
        worktreeName,
        tmuxEnabled,
        worktreePrNumber,
        messagingSocketPath,
      })
    }
  }

  setupHooks.initSinks?.()
  logEvent('copilot_started', {})

  checkRootBypassPermissionsSafety(
    permissionMode,
    allowDangerouslySkipPermissions,
  )

  if (process.env.NODE_ENV === 'test') {
    return
  }

  const projectConfig = getCurrentProjectConfig()
  if (
    projectConfig.lastCost !== undefined &&
    projectConfig.lastDuration !== undefined
  ) {
    logEvent('copilot_exit', {
      last_session_cost: projectConfig.lastCost,
      last_session_duration: projectConfig.lastDuration,
      ...(projectConfig.lastAPIDuration !== undefined
        ? { last_session_api_duration: projectConfig.lastAPIDuration }
        : {}),
      ...(projectConfig.lastToolDuration !== undefined
        ? { last_session_tool_duration: projectConfig.lastToolDuration }
        : {}),
    })
  }
}
