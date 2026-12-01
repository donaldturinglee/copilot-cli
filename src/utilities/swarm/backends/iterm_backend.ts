/**
 * `ITermBackend` (`PaneBackend`):
 * Drives native iTerm2 split panes via the `it2` Python API CLI:
 * - First teammate splits vertically (`it2 session split -v [-s <leaderSessionId>]`)
 *   to establish a side-by-side teammate column.
 * - Subsequent teammates split horizontally (`it2 session split -s <lastTeammateId>`)
 *   to stack inside the teammate column.
 * - Dead sessions are pruned against `it2 session list` before splitting.
 * - Accepts an injectable `CommandRunner` for deterministic unit tests.
 */

import type { AgentColorName } from '../../../types/forward.js'
import { logForDebugging } from '../../debug.js'
import {
  getLeaderITermSessionId,
  getSwarmCommandRunner,
  IT2_COMMAND,
  isInITerm2,
  isIt2CliAvailable,
} from './detection.js'
import { registerITermBackend } from './registry.js'
import type {
  CommandResult,
  CommandRunner,
  CreatePaneResult,
  PaneBackend,
  PaneId,
} from './types.js'

const UUID_PATTERN =
  /[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}/g

const ITERM_TAB_RGB_MAP: Record<AgentColorName, [number, number, number]> = {
  red: [220, 60, 60],
  blue: [70, 130, 230],
  green: [60, 180, 90],
  yellow: [225, 185, 50],
  purple: [160, 90, 220],
  orange: [235, 135, 50],
  pink: [230, 100, 175],
  cyan: [60, 195, 210],
}

export type ITermBackendOptions = {
  runCommand?: CommandRunner
  inITerm2?: boolean
  leaderSessionId?: string | null
}

function parseCreatedSessionId(output: string): string {
  const uuidMatches = output.match(UUID_PATTERN)
  if (uuidMatches && uuidMatches.length > 0) {
    return uuidMatches[uuidMatches.length - 1]!
  }
  const trimmed = output.trim()
  const colonIdx = trimmed.lastIndexOf(':')
  if (colonIdx >= 0) {
    const candidate = trimmed.slice(colonIdx + 1).trim()
    if (candidate.length > 0) {
      return candidate
    }
  }
  return trimmed
}

export class ITermBackend implements PaneBackend {
  readonly type = 'iterm2' as const
  readonly displayName = 'iTerm2'
  readonly supportsHideShow = false

  private readonly customRunner: CommandRunner | undefined
  private readonly inITerm2Override: boolean | undefined
  private readonly leaderSessionOverride: string | null | undefined

  private teammateSessionIds: PaneId[] = []
  private creationChain: Promise<unknown> = Promise.resolve()

  constructor(options?: ITermBackendOptions) {
    this.customRunner = options?.runCommand
    this.inITerm2Override = options?.inITerm2
    this.leaderSessionOverride = options?.leaderSessionId
  }

  private getRunner(): CommandRunner {
    return this.customRunner ?? getSwarmCommandRunner()
  }

  private resolveInITerm2(): boolean {
    if (this.inITerm2Override !== undefined) {
      return this.inITerm2Override
    }
    return isInITerm2()
  }

  private resolveLeaderSessionId(): string | null {
    if (this.leaderSessionOverride !== undefined) {
      return this.leaderSessionOverride
    }
    return getLeaderITermSessionId()
  }

  private async runIt2(args: string[]): Promise<CommandResult> {
    return this.getRunner()(IT2_COMMAND, args)
  }

  private withCreationLock<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.creationChain.then(fn, fn)
    this.creationChain = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  async isAvailable(): Promise<boolean> {
    if (!this.resolveInITerm2()) {
      return false
    }
    if (this.customRunner) {
      const res = await this.customRunner(IT2_COMMAND, ['--version'])
      return res.code === 0
    }
    return isIt2CliAvailable()
  }

  async isRunningInside(): Promise<boolean> {
    return this.resolveInITerm2()
  }

  private async pruneClosedTeammateSessions(): Promise<void> {
    if (this.teammateSessionIds.length === 0) {
      return
    }
    const listRes = await this.runIt2(['session', 'list'])
    if (listRes.code !== 0) {
      return
    }
    const stdout = listRes.stdout
    this.teammateSessionIds = this.teammateSessionIds.filter(id =>
      stdout.includes(id),
    )
  }

  async createTeammatePaneInSwarmView(
    name: string,
    color: AgentColorName,
  ): Promise<CreatePaneResult> {
    return this.withCreationLock(async () => {
      await this.pruneClosedTeammateSessions()

      const isFirstTeammate = this.teammateSessionIds.length === 0
      const leaderSessionId = this.resolveLeaderSessionId()

      let splitArgs: string[]
      if (isFirstTeammate) {
        splitArgs = leaderSessionId
          ? ['session', 'split', '-v', '-s', leaderSessionId]
          : ['session', 'split', '-v']
      } else {
        const lastTeammateSession =
          this.teammateSessionIds[this.teammateSessionIds.length - 1]!
        splitArgs = ['session', 'split', '-s', lastTeammateSession]
      }

      const splitRes = await this.runIt2(splitArgs)
      if (splitRes.code !== 0) {
        throw new Error(
          `it2 session split failed (${splitRes.code}): ${splitRes.stderr.trim()}`,
        )
      }

      const paneId = parseCreatedSessionId(splitRes.stdout)
      if (!paneId) {
        throw new Error('it2 session split returned an empty session ID')
      }

      this.teammateSessionIds.push(paneId)

      await this.setPaneTitle(paneId, name, color)
      await this.setPaneBorderColor(paneId, color)

      logForDebugging(
        `[ITermBackend] Created iTerm2 session ${paneId} for ${name} (first=${isFirstTeammate})`,
      )

      return {
        paneId,
        isFirstTeammate,
      }
    })
  }

  async sendCommandToPane(
    paneId: PaneId,
    command: string,
    _useExternalSession?: boolean,
  ): Promise<void> {
    const res = await this.runIt2(['session', 'run', '-s', paneId, command])
    if (res.code !== 0) {
      throw new Error(
        `it2 session run for ${paneId} failed (${res.code}): ${res.stderr.trim()}`,
      )
    }
  }

  async setPaneBorderColor(
    paneId: PaneId,
    color: AgentColorName,
    _useExternalSession?: boolean,
  ): Promise<void> {
    const [r, g, b] = ITERM_TAB_RGB_MAP[color] ?? ITERM_TAB_RGB_MAP.blue
    await this.runIt2([
      'session',
      'set-color',
      '-s',
      paneId,
      `${r},${g},${b}`,
    ])
  }

  async setPaneTitle(
    paneId: PaneId,
    name: string,
    _color: AgentColorName,
    _useExternalSession?: boolean,
  ): Promise<void> {
    await this.runIt2(['session', 'set-name', '-s', paneId, name])
  }

  async enablePaneBorderStatus(
    _windowTarget?: string,
    _useExternalSession?: boolean,
  ): Promise<void> {
    // iTerm2 displays session names natively via session title bars
  }

  async rebalancePanes(
    _windowTarget: string,
    _hasLeader: boolean,
  ): Promise<void> {
    // iTerm2 splits automatically proportion panes inside the teammate column
  }

  async killPane(
    paneId: PaneId,
    _useExternalSession?: boolean,
  ): Promise<boolean> {
    const res = await this.runIt2(['session', 'close', '-f', '-s', paneId])
    this.teammateSessionIds = this.teammateSessionIds.filter(
      id => id !== paneId,
    )
    return res.code === 0
  }

  async hidePane(
    _paneId: PaneId,
    _useExternalSession?: boolean,
  ): Promise<boolean> {
    return false
  }

  async showPane(
    _paneId: PaneId,
    _targetWindowOrPane: string,
    _useExternalSession?: boolean,
  ): Promise<boolean> {
    return false
  }
}

registerITermBackend(() => new ITermBackend())
