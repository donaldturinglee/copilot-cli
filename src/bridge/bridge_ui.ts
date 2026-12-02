import chalk from 'chalk'
import {
  buildBridgeConnectUrl,
  buildBridgeSessionUrl,
  renderTerminalQrBlock,
} from './bridge_status_util.js'
import type {
  BridgeConfig,
  BridgeLogger,
  SessionActivity,
  SpawnMode,
} from './types.js'

export function createBridgeLogger(options: {
  verbose: boolean
  write?: (s: string) => void
}): BridgeLogger {
  const write = options.write ?? ((s: string) => process.stdout.write(s))
  const verbose = options.verbose

  let repoName = ''
  let branch = ''
  let debugLogPath = ''
  let connectUrl = ''
  let qrVisible = false
  let activeCount = 0
  let maxCount = 1
  let spawnMode: SpawnMode = 'single-session'
  const sessions = new Map<
    string,
    { url: string; title?: string; activity?: SessionActivity }
  >()

  function renderQrIfVisible(): void {
    if (qrVisible && connectUrl) {
      write(`${chalk.dim(renderTerminalQrBlock(connectUrl))}\n`)
    }
  }

  return {
    printBanner(config: BridgeConfig, environmentId: string) {
      connectUrl = buildBridgeConnectUrl(
        environmentId,
        config.sessionIngressUrl,
      )
      maxCount = config.maxSessions
      spawnMode = config.spawnMode
      write(
        `${chalk.bold.cyan('Remote Control ready')} ${chalk.dim(`(${config.machineName})`)}\n` +
          `  Connect: ${chalk.underline(connectUrl)}\n`,
      )
      renderQrIfVisible()
    },

    logSessionStart(sessionId: string, prompt: string) {
      const preview = prompt ? `: ${prompt.slice(0, 60)}` : ''
      write(`${chalk.green('●')} Session ${sessionId} started${preview}\n`)
    },

    logSessionComplete(sessionId: string, durationMs: number) {
      const secs = (durationMs / 1000).toFixed(1)
      write(`${chalk.green('✓')} Session ${sessionId} completed (${secs}s)\n`)
    },

    logSessionFailed(sessionId: string, error: string) {
      write(`${chalk.red('✕')} Session ${sessionId} failed: ${error}\n`)
    },

    logStatus(message: string) {
      write(`${chalk.dim(message)}\n`)
    },

    logVerbose(message: string) {
      if (verbose) {
        write(`${chalk.dim(`[verbose] ${message}`)}\n`)
      }
    },

    logError(message: string) {
      write(`${chalk.red(`Error: ${message}`)}\n`)
    },

    logReconnected(disconnectedMs: number) {
      const secs = (disconnectedMs / 1000).toFixed(1)
      write(`${chalk.green('●')} Reconnected after ${secs}s\n`)
    },

    updateIdleStatus() {
      const suffix = [repoName, branch].filter(Boolean).join(' · ')
      write(
        `${chalk.green('●')} Ready${suffix ? chalk.dim(` · ${suffix}`) : ''}\n`,
      )
    },

    updateReconnectingStatus(delayStr: string, elapsedStr: string) {
      write(
        `${chalk.yellow('◐')} Reconnecting in ${delayStr} (disconnected ${elapsedStr})\n`,
      )
    },

    updateSessionStatus(
      sessionId: string,
      elapsed: string,
      activity: SessionActivity,
    ) {
      write(
        `${chalk.cyan('●')} [${sessionId.slice(0, 12)}] ${activity.summary} ${chalk.dim(`(${elapsed})`)}\n`,
      )
    },

    clearStatus() {
      // No-op in append-friendly terminal logger
    },

    setRepoInfo(nextRepoName: string, nextBranch: string) {
      repoName = nextRepoName
      branch = nextBranch
    },

    setDebugLogPath(path: string) {
      debugLogPath = path
      if (verbose && debugLogPath) {
        write(`${chalk.dim(`Logs: ${debugLogPath}`)}\n`)
      }
    },

    setAttached(sessionId: string) {
      const url = buildBridgeSessionUrl(sessionId)
      write(`${chalk.cyan('●')} Attached: ${chalk.underline(url)}\n`)
    },

    updateFailedStatus(error: string) {
      write(`${chalk.red('✕')} Remote Control failed: ${error}\n`)
    },

    toggleQr() {
      qrVisible = !qrVisible
      renderQrIfVisible()
    },

    updateSessionCount(active: number, max: number, mode: SpawnMode) {
      activeCount = active
      maxCount = max
      spawnMode = mode
    },

    setSpawnModeDisplay(mode: 'same-dir' | 'worktree' | null) {
      if (mode) spawnMode = mode
    },

    addSession(sessionId: string, url: string) {
      sessions.set(sessionId, { url })
    },

    updateSessionActivity(sessionId: string, activity: SessionActivity) {
      const entry = sessions.get(sessionId)
      if (entry) {
        entry.activity = activity
      }
    },

    setSessionTitle(sessionId: string, title: string) {
      const entry = sessions.get(sessionId)
      if (entry) {
        entry.title = title
      }
    },

    removeSession(sessionId: string) {
      sessions.delete(sessionId)
    },

    refreshDisplay() {
      if (verbose && maxCount > 1) {
        write(
          `${chalk.dim(`Sessions: ${activeCount}/${maxCount} (${spawnMode})`)}\n`,
        )
      }
    },
  }
}
