/**
 * `PaneBackendExecutor` (`TeammateExecutor` adapter):
 * Wraps any `PaneBackend` (`TmuxBackend` or `ITermBackend`) behind the uniform
 * `TeammateExecutor` interface so callers spawn, message, terminate, and kill
 * external pane teammates identically to in-process teammates.
 */

import type { AgentColorName } from '../../../types/forward.js'
import { logForDebugging } from '../../debug.js'
import { formatAgentId, parseAgentId } from '../../peer_address.js'
import { jsonStringify } from '../../slow_operations.js'
import {
  createShutdownRequestMessage,
  writeToMailbox,
} from '../../teammate_mailbox.js'
import { SWARM_SESSION_NAME, TEAM_LEAD_NAME } from '../constants.js'
import {
  buildInheritedCliFlags,
  buildInheritedEnvVars,
  formatTeammateShellCommand,
} from '../spawn_utils.js'
import {
  addMemberToTeamFileAsync,
  readTeamFileAsync,
  removeMemberByAgentId,
} from '../team_helpers.js'
import { assignTeammateColor } from '../teammate_layout_manager.js'
import type {
  BackendType,
  PaneBackend,
  PaneId,
  TeammateExecutor,
  TeammateMessage,
  TeammateSpawnConfig,
  TeammateSpawnResult,
} from './types.js'

type TrackedPaneEntry = {
  paneId: PaneId
  useExternalSession: boolean
  teamName: string
  agentName: string
}

export class PaneBackendExecutor implements TeammateExecutor {
  readonly type: BackendType

  private readonly backend: PaneBackend
  private readonly activePanes = new Map<string, TrackedPaneEntry>()

  constructor(backend: PaneBackend) {
    this.backend = backend
    this.type = backend.type
  }

  getPaneBackend(): PaneBackend {
    return this.backend
  }

  async isAvailable(): Promise<boolean> {
    return this.backend.isAvailable()
  }

  async spawn(config: TeammateSpawnConfig): Promise<TeammateSpawnResult> {
    const agentId = formatAgentId(config.name, config.teamName)
    const color: AgentColorName =
      config.color ?? assignTeammateColor(agentId)

    try {
      const runningInside = await this.backend.isRunningInside()
      const useExternalSession = !runningInside

      const { paneId } = await this.backend.createTeammatePaneInSwarmView(
        config.name,
        color,
      )

      // Deliver initial prompt into mailbox so external teammate picks it up immediately
      await writeToMailbox(
        config.name,
        {
          from: TEAM_LEAD_NAME,
          text: config.prompt,
          timestamp: new Date().toISOString(),
        },
        config.teamName,
      )

      const cliFlags = buildInheritedCliFlags({
        planModeRequired: config.planModeRequired,
        model: config.model,
      })

      const envVars = buildInheritedEnvVars({
        agentId,
        agentName: config.name,
        teamName: config.teamName,
        color,
        planModeRequired: config.planModeRequired,
        parentSessionId: config.parentSessionId,
      })

      const effectiveCwd = config.worktreePath ?? config.cwd
      const shellCommand = formatTeammateShellCommand({
        cliArgs: [
          '--agent-id',
          agentId,
          '--agent-name',
          config.name,
          '--team-name',
          config.teamName,
          ...cliFlags,
        ],
        envVars,
        cwd: effectiveCwd,
      })

      await this.backend.sendCommandToPane(
        paneId,
        shellCommand,
        useExternalSession,
      )

      this.activePanes.set(agentId, {
        paneId,
        useExternalSession,
        teamName: config.teamName,
        agentName: config.name,
      })

      await addMemberToTeamFileAsync(config.teamName, {
        agentId,
        name: config.name,
        agentType: 'teammate',
        model: config.model,
        prompt: config.prompt,
        color,
        planModeRequired: config.planModeRequired,
        joinedAt: Date.now(),
        tmuxPaneId: paneId,
        cwd: config.cwd,
        worktreePath: config.worktreePath,
        subscriptions: [],
        backendType: this.backend.type,
        isActive: true,
        mode: config.planModeRequired ? 'plan' : 'default',
      })

      logForDebugging(
        `[PaneBackendExecutor] Spawned ${agentId} in ${this.backend.type} pane ${paneId} (session=${useExternalSession ? SWARM_SESSION_NAME : 'current'})`,
      )

      return {
        success: true,
        agentId,
        paneId,
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      logForDebugging(
        `[PaneBackendExecutor] Failed to spawn ${agentId}: ${msg}`,
        { level: 'error' },
      )
      return {
        success: false,
        agentId,
        error: msg,
      }
    }
  }

  async sendMessage(agentId: string, message: TeammateMessage): Promise<void> {
    const parsed = parseAgentId(agentId)
    if (!parsed) {
      throw new Error(
        `Invalid agentId "${agentId}": expected "<agentName>@<teamName>"`,
      )
    }

    await writeToMailbox(
      parsed.agentName,
      {
        from: message.from,
        text: message.text,
        timestamp: message.timestamp ?? new Date().toISOString(),
        color: message.color,
        summary: message.summary,
      },
      parsed.teamName,
    )
  }

  async terminate(agentId: string, reason?: string): Promise<boolean> {
    const parsed = parseAgentId(agentId)
    if (!parsed) {
      return false
    }

    const shutdownMsg = createShutdownRequestMessage({
      requestId: `shutdown-${Date.now()}@${agentId}`,
      from: TEAM_LEAD_NAME,
      reason: reason ?? 'Graceful shutdown requested by team lead',
    })

    await writeToMailbox(
      parsed.agentName,
      {
        from: TEAM_LEAD_NAME,
        text: jsonStringify(shutdownMsg),
        timestamp: new Date().toISOString(),
        summary: 'Shutdown request',
      },
      parsed.teamName,
    )

    return true
  }

  async kill(agentId: string): Promise<boolean> {
    let tracked = this.activePanes.get(agentId)
    const parsed = parseAgentId(agentId)

    if (!tracked && parsed) {
      const teamFile = await readTeamFileAsync(parsed.teamName)
      const member = teamFile?.members.find(m => m.agentId === agentId)
      if (member?.tmuxPaneId) {
        const runningInside = await this.backend.isRunningInside()
        tracked = {
          paneId: member.tmuxPaneId,
          useExternalSession: !runningInside,
          teamName: parsed.teamName,
          agentName: parsed.agentName,
        }
      }
    }

    if (!tracked) {
      return false
    }

    const killed = await this.backend.killPane(
      tracked.paneId,
      tracked.useExternalSession,
    )
    this.activePanes.delete(agentId)
    if (parsed) {
      removeMemberByAgentId(parsed.teamName, agentId)
    }
    return killed
  }

  async isActive(agentId: string): Promise<boolean> {
    if (this.activePanes.has(agentId)) {
      return true
    }
    const parsed = parseAgentId(agentId)
    if (!parsed) {
      return false
    }
    const teamFile = await readTeamFileAsync(parsed.teamName)
    const member = teamFile?.members.find(m => m.agentId === agentId)
    return Boolean(member?.tmuxPaneId)
  }
}

export function createPaneBackendExecutor(
  backend: PaneBackend,
): PaneBackendExecutor {
  return new PaneBackendExecutor(backend)
}
