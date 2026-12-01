/**
 * `TmuxBackend` (`PaneBackend`):
 * Manages teammate panes in tmux with two modes:
 * 1. Inside tmux (`TMUX` set): splits current window with a **30/70** leader-to-teammates
 *    `main-vertical` layout (leader on left at 30%, teammates stacked/split on right at 70%),
 *    plus hidden-session (`claude-hidden`) `break-pane` / `join-pane` support.
 * 2. Outside tmux: creates an isolated external tmux server socket (`-L claude-swarm-<pid>`)
 *    with session `claude-swarm` and window `swarm-view` using a `tiled` layout.
 *
 * Accepts an injectable `CommandRunner` so unit tests can verify exact tmux CLI
 * arguments without requiring a live tmux server.
 */

import type { AgentColorName } from '../../../types/forward.js'
import { logForDebugging } from '../../debug.js'
import { sleep } from '../../sleep.js'
import {
  getSwarmSocketName,
  HIDDEN_SESSION_NAME,
  SWARM_SESSION_NAME,
  SWARM_VIEW_WINDOW_NAME,
  TMUX_COMMAND,
} from '../constants.js'
import {
  getLeaderPaneId,
  getSwarmCommandRunner,
  isInsideTmuxSync,
  isTmuxAvailable,
} from './detection.js'
import { registerTmuxBackend } from './registry.js'
import type {
  CommandResult,
  CommandRunner,
  CreatePaneResult,
  PaneBackend,
  PaneId,
} from './types.js'

export const TMUX_COLOR_MAP: Record<AgentColorName, string> = {
  red: 'red',
  blue: 'blue',
  green: 'green',
  yellow: 'yellow',
  purple: 'magenta',
  orange: 'colour208',
  pink: 'colour205',
  cyan: 'cyan',
}

export type TmuxBackendOptions = {
  runCommand?: CommandRunner
  insideTmux?: boolean
  leaderPaneId?: string | null
  shellInitDelayMs?: number
  swarmSocketName?: string
}

export class TmuxBackend implements PaneBackend {
  readonly type = 'tmux' as const
  readonly displayName = 'tmux'
  readonly supportsHideShow = true

  private readonly customRunner: CommandRunner | undefined
  private readonly insideTmuxOverride: boolean | undefined
  private readonly leaderPaneOverride: string | null | undefined
  private readonly shellInitDelayMs: number
  private readonly swarmSocketName: string

  private teammatePaneIds: PaneId[] = []
  private externalSessionInitialized = false
  private swarmWindowTarget: string | null = null
  private borderStatusEnabledWindows = new Set<string>()
  private creationChain: Promise<unknown> = Promise.resolve()

  constructor(options?: TmuxBackendOptions) {
    this.customRunner = options?.runCommand
    this.insideTmuxOverride = options?.insideTmux
    this.leaderPaneOverride = options?.leaderPaneId
    this.shellInitDelayMs = options?.shellInitDelayMs ?? 200
    this.swarmSocketName = options?.swarmSocketName ?? getSwarmSocketName()
  }

  private getRunner(): CommandRunner {
    return this.customRunner ?? getSwarmCommandRunner()
  }

  private resolveInsideTmux(): boolean {
    if (this.insideTmuxOverride !== undefined) {
      return this.insideTmuxOverride
    }
    return isInsideTmuxSync()
  }

  private resolveLeaderPaneId(): string | null {
    if (this.leaderPaneOverride !== undefined) {
      return this.leaderPaneOverride
    }
    return getLeaderPaneId()
  }

  private async runTmux(
    args: string[],
    useExternalSession = false,
  ): Promise<CommandResult> {
    const fullArgs = useExternalSession
      ? ['-L', this.swarmSocketName, ...args]
      : args
    return this.getRunner()(TMUX_COMMAND, fullArgs)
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
    if (this.customRunner) {
      const res = await this.customRunner(TMUX_COMMAND, ['-V'])
      return res.code === 0
    }
    return isTmuxAvailable()
  }

  async isRunningInside(): Promise<boolean> {
    return this.resolveInsideTmux()
  }

  async createTeammatePaneInSwarmView(
    name: string,
    color: AgentColorName,
  ): Promise<CreatePaneResult> {
    return this.withCreationLock(async () => {
      const inside = this.resolveInsideTmux()
      if (inside) {
        return this.createPaneInsideTmux(name, color)
      }
      return this.createPaneInExternalSwarmSession(name, color)
    })
  }

  private async resolveCurrentWindowTarget(
    leaderPane: string | null,
  ): Promise<string> {
    if (this.swarmWindowTarget) {
      return this.swarmWindowTarget
    }
    const targetArgs = leaderPane
      ? ['display-message', '-t', leaderPane, '-p', '#{session_name}:#{window_index}']
      : ['display-message', '-p', '#{session_name}:#{window_index}']
    const res = await this.runTmux(targetArgs, false)
    const target = res.code === 0 ? res.stdout.trim() : ''
    this.swarmWindowTarget = target || (leaderPane ?? '')
    return this.swarmWindowTarget
  }

  private async createPaneInsideTmux(
    name: string,
    color: AgentColorName,
  ): Promise<CreatePaneResult> {
    const leaderPane = this.resolveLeaderPaneId()
    const windowTarget = await this.resolveCurrentWindowTarget(leaderPane)
    const isFirstTeammate = this.teammatePaneIds.length === 0

    let splitArgs: string[]
    if (isFirstTeammate) {
      // 30% leader on the left, 70% teammate column on the right
      splitArgs = leaderPane
        ? [
            'split-window',
            '-t',
            leaderPane,
            '-h',
            '-l',
            '70%',
            '-P',
            '-F',
            '#{pane_id}',
          ]
        : ['split-window', '-h', '-l', '70%', '-P', '-F', '#{pane_id}']
    } else {
      const splitTarget =
        this.teammatePaneIds[
          (this.teammatePaneIds.length - 1) % this.teammatePaneIds.length
        ]!
      splitArgs = [
        'split-window',
        '-t',
        splitTarget,
        '-v',
        '-P',
        '-F',
        '#{pane_id}',
      ]
    }

    const splitRes = await this.runTmux(splitArgs, false)
    if (splitRes.code !== 0) {
      throw new Error(
        `tmux split-window failed (${splitRes.code}): ${splitRes.stderr.trim()}`,
      )
    }

    const paneId = splitRes.stdout.trim()
    if (!paneId) {
      throw new Error('tmux split-window returned an empty pane ID')
    }

    this.teammatePaneIds.push(paneId)

    await this.setPaneTitle(paneId, name, color, false)
    await this.setPaneBorderColor(paneId, color, false)
    await this.enablePaneBorderStatus(windowTarget, false)

    if (!isFirstTeammate && windowTarget) {
      await this.rebalancePanes(windowTarget, true)
    }

    if (this.shellInitDelayMs > 0) {
      await sleep(this.shellInitDelayMs)
    }

    logForDebugging(
      `[TmuxBackend] Created inside-tmux pane ${paneId} for ${name} (first=${isFirstTeammate})`,
    )

    return { paneId, isFirstTeammate }
  }

  private async createPaneInExternalSwarmSession(
    name: string,
    color: AgentColorName,
  ): Promise<CreatePaneResult> {
    const windowTarget = `${SWARM_SESSION_NAME}:${SWARM_VIEW_WINDOW_NAME}`
    const isFirstTeammate = !this.externalSessionInitialized

    let paneId: string
    if (!this.externalSessionInitialized) {
      const hasRes = await this.runTmux(
        ['has-session', '-t', SWARM_SESSION_NAME],
        true,
      )
      if (hasRes.code !== 0) {
        const newSessionRes = await this.runTmux(
          [
            'new-session',
            '-d',
            '-s',
            SWARM_SESSION_NAME,
            '-n',
            SWARM_VIEW_WINDOW_NAME,
            '-P',
            '-F',
            '#{pane_id}',
          ],
          true,
        )
        if (newSessionRes.code !== 0) {
          throw new Error(
            `tmux new-session failed (${newSessionRes.code}): ${newSessionRes.stderr.trim()}`,
          )
        }
        paneId = newSessionRes.stdout.trim()
      } else {
        const splitRes = await this.runTmux(
          [
            'split-window',
            '-t',
            windowTarget,
            '-h',
            '-P',
            '-F',
            '#{pane_id}',
          ],
          true,
        )
        if (splitRes.code !== 0) {
          throw new Error(
            `tmux split-window failed (${splitRes.code}): ${splitRes.stderr.trim()}`,
          )
        }
        paneId = splitRes.stdout.trim()
      }
      this.externalSessionInitialized = true
    } else {
      const targetPane =
        this.teammatePaneIds[this.teammatePaneIds.length - 1] ?? windowTarget
      const splitRes = await this.runTmux(
        ['split-window', '-t', targetPane, '-v', '-P', '-F', '#{pane_id}'],
        true,
      )
      if (splitRes.code !== 0) {
        throw new Error(
          `tmux split-window failed (${splitRes.code}): ${splitRes.stderr.trim()}`,
        )
      }
      paneId = splitRes.stdout.trim()
    }

    if (!paneId) {
      throw new Error('tmux pane creation returned an empty pane ID')
    }

    this.teammatePaneIds.push(paneId)

    await this.setPaneTitle(paneId, name, color, true)
    await this.setPaneBorderColor(paneId, color, true)
    await this.enablePaneBorderStatus(windowTarget, true)

    if (!isFirstTeammate) {
      await this.rebalancePanes(windowTarget, false)
    }

    if (this.shellInitDelayMs > 0) {
      await sleep(this.shellInitDelayMs)
    }

    return { paneId, isFirstTeammate }
  }

  async sendCommandToPane(
    paneId: PaneId,
    command: string,
    useExternalSession = false,
  ): Promise<void> {
    const res = await this.runTmux(
      ['send-keys', '-t', paneId, command, 'Enter'],
      useExternalSession,
    )
    if (res.code !== 0) {
      throw new Error(
        `tmux send-keys to ${paneId} failed (${res.code}): ${res.stderr.trim()}`,
      )
    }
  }

  async setPaneBorderColor(
    paneId: PaneId,
    color: AgentColorName,
    useExternalSession = false,
  ): Promise<void> {
    const tmuxColor = TMUX_COLOR_MAP[color] ?? 'blue'
    await this.runTmux(
      [
        'set-option',
        '-p',
        '-t',
        paneId,
        'pane-border-style',
        `fg=${tmuxColor}`,
      ],
      useExternalSession,
    )
    await this.runTmux(
      [
        'set-option',
        '-p',
        '-t',
        paneId,
        'pane-active-border-style',
        `fg=${tmuxColor}`,
      ],
      useExternalSession,
    )
  }

  async setPaneTitle(
    paneId: PaneId,
    name: string,
    color: AgentColorName,
    useExternalSession = false,
  ): Promise<void> {
    const tmuxColor = TMUX_COLOR_MAP[color] ?? 'blue'
    const formattedTitle = `#[fg=${tmuxColor},bold] ${name} #[default]`
    await this.runTmux(
      ['select-pane', '-t', paneId, '-T', formattedTitle],
      useExternalSession,
    )
  }

  async enablePaneBorderStatus(
    windowTarget?: string,
    useExternalSession = false,
  ): Promise<void> {
    const key = `${useExternalSession ? 'ext' : 'int'}:${windowTarget ?? 'current'}`
    if (this.borderStatusEnabledWindows.has(key)) {
      return
    }
    this.borderStatusEnabledWindows.add(key)

    const targetArgs = windowTarget ? ['-t', windowTarget] : []
    await this.runTmux(
      ['set-option', '-w', ...targetArgs, 'pane-border-status', 'top'],
      useExternalSession,
    )
    await this.runTmux(
      [
        'set-option',
        '-w',
        ...targetArgs,
        'pane-border-format',
        '#{pane_title}',
      ],
      useExternalSession,
    )
  }

  async rebalancePanes(
    windowTarget: string,
    hasLeader: boolean,
  ): Promise<void> {
    if (hasLeader) {
      await this.runTmux(
        ['select-layout', '-t', windowTarget, 'main-vertical'],
        false,
      )
      const leaderPane = this.resolveLeaderPaneId()
      if (leaderPane) {
        await this.runTmux(
          ['resize-pane', '-t', leaderPane, '-x', '30%'],
          false,
        )
      }
      return
    }

    await this.runTmux(
      ['select-layout', '-t', windowTarget, 'tiled'],
      true,
    )
  }

  async killPane(
    paneId: PaneId,
    useExternalSession = false,
  ): Promise<boolean> {
    const res = await this.runTmux(
      ['kill-pane', '-t', paneId],
      useExternalSession,
    )
    this.teammatePaneIds = this.teammatePaneIds.filter(id => id !== paneId)
    return res.code === 0
  }

  async hidePane(
    paneId: PaneId,
    useExternalSession = false,
  ): Promise<boolean> {
    const hasHidden = await this.runTmux(
      ['has-session', '-t', HIDDEN_SESSION_NAME],
      useExternalSession,
    )
    if (hasHidden.code !== 0) {
      const createHidden = await this.runTmux(
        ['new-session', '-d', '-s', HIDDEN_SESSION_NAME],
        useExternalSession,
      )
      if (createHidden.code !== 0) {
        return false
      }
    }

    const breakRes = await this.runTmux(
      ['break-pane', '-d', '-s', paneId, '-t', `${HIDDEN_SESSION_NAME}:`],
      useExternalSession,
    )
    if (breakRes.code !== 0) {
      return false
    }

    this.teammatePaneIds = this.teammatePaneIds.filter(id => id !== paneId)
    return true
  }

  async showPane(
    paneId: PaneId,
    targetWindowOrPane: string,
    useExternalSession = false,
  ): Promise<boolean> {
    const joinRes = await this.runTmux(
      ['join-pane', '-h', '-s', paneId, '-t', targetWindowOrPane],
      useExternalSession,
    )
    if (joinRes.code !== 0) {
      return false
    }

    if (!this.teammatePaneIds.includes(paneId)) {
      this.teammatePaneIds.push(paneId)
    }

    if (!useExternalSession) {
      await this.rebalancePanes(targetWindowOrPane, true)
    } else {
      await this.rebalancePanes(targetWindowOrPane, false)
    }
    return true
  }
}

registerTmuxBackend(() => new TmuxBackend())
