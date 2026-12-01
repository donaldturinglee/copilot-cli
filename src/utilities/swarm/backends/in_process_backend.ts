/**
 * `InProcessBackend` (`TeammateExecutor`):
 * Executes multiple swarm teammates concurrently inside the leader's Node/Bun
 * process using `AsyncLocalStorage` (`TeammateContext`), lock-protected file
 * mailboxes, and `InProcessTeammateTask` state.
 */

import {
  findTeammateTaskByAgentId,
  requestTeammateShutdown,
} from '../../../tasks/in_process_teammate_task/in_process_teammate_task.js'
import type { ToolUseContext } from '../../../tool.js'
import { logForDebugging } from '../../debug.js'
import { formatAgentId, parseAgentId } from '../../peer_address.js'
import { jsonStringify } from '../../slow_operations.js'
import {
  createShutdownRequestMessage,
  writeToMailbox,
} from '../../teammate_mailbox.js'
import { TEAM_LEAD_NAME } from '../constants.js'
import {
  type InProcessTurnExecutor,
  startInProcessTeammate,
} from '../in_process_runner.js'
import {
  killInProcessTeammate,
  spawnInProcessTeammate,
} from '../spawn_in_process.js'
import type {
  TeammateExecutor,
  TeammateMessage,
  TeammateSpawnConfig,
  TeammateSpawnResult,
} from './types.js'

export type InProcessBackendOptions = {
  toolUseContext?: ToolUseContext
  pollIntervalMs?: number
  turnExecutor?: InProcessTurnExecutor
}

export class InProcessBackend implements TeammateExecutor {
  readonly type = 'in-process' as const

  private context: ToolUseContext | undefined
  private readonly pollIntervalMs: number | undefined
  private readonly turnExecutor: InProcessTurnExecutor | undefined

  constructor(options?: InProcessBackendOptions) {
    this.context = options?.toolUseContext
    this.pollIntervalMs = options?.pollIntervalMs
    this.turnExecutor = options?.turnExecutor
  }

  setContext(context: ToolUseContext | undefined): void {
    this.context = context
  }

  getContext(): ToolUseContext | undefined {
    return this.context
  }

  async isAvailable(): Promise<boolean> {
    return true
  }

  async spawn(config: TeammateSpawnConfig): Promise<TeammateSpawnResult> {
    const agentId = formatAgentId(config.name, config.teamName)
    if (!this.context?.setAppState) {
      return {
        success: false,
        agentId,
        error:
          'InProcessBackend requires ToolUseContext with setAppState (call setContext first).',
      }
    }

    const spawnOut = await spawnInProcessTeammate(
      {
        name: config.name,
        teamName: config.teamName,
        prompt: config.prompt,
        color: config.color,
        planModeRequired: Boolean(config.planModeRequired),
        model: config.model,
        cwd: config.cwd,
        worktreePath: config.worktreePath,
      },
      {
        setAppState: this.context.setAppState,
      },
    )

    if (
      !spawnOut.success ||
      !spawnOut.taskId ||
      !spawnOut.abortController ||
      !spawnOut.teammateContext
    ) {
      return {
        success: false,
        agentId: spawnOut.agentId,
        error: spawnOut.error ?? 'Failed to initialize in-process teammate task',
      }
    }

    startInProcessTeammate({
      identity: {
        agentId: spawnOut.agentId,
        agentName: config.name,
        teamName: config.teamName,
        color: config.color,
        planModeRequired: Boolean(config.planModeRequired),
        parentSessionId: config.parentSessionId,
      },
      taskId: spawnOut.taskId,
      prompt: config.prompt,
      model: config.model,
      systemPrompt: config.systemPrompt,
      systemPromptMode: config.systemPromptMode,
      toolUseContext: this.context,
      abortController: spawnOut.abortController,
      teammateContext: spawnOut.teammateContext,
      allowedTools: config.permissions,
      allowPermissionPrompts: config.allowPermissionPrompts ?? true,
      pollIntervalMs: this.pollIntervalMs,
      turnExecutor: this.turnExecutor,
    })

    return {
      success: true,
      agentId: spawnOut.agentId,
      taskId: spawnOut.taskId,
      abortController: spawnOut.abortController,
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

    if (this.context?.getAppState && this.context.setAppState) {
      const task = findTeammateTaskByAgentId(
        agentId,
        this.context.getAppState().tasks,
      )
      if (!task || task.status !== 'running') {
        return false
      }
      requestTeammateShutdown(task.id, this.context.setAppState)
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

    logForDebugging(`[InProcessBackend] Sent shutdown request to ${agentId}`)
    return true
  }

  async kill(agentId: string): Promise<boolean> {
    if (!this.context?.getAppState || !this.context.setAppState) {
      return false
    }
    const task = findTeammateTaskByAgentId(
      agentId,
      this.context.getAppState().tasks,
    )
    if (!task) {
      return false
    }
    return killInProcessTeammate(task.id, this.context.setAppState)
  }

  async isActive(agentId: string): Promise<boolean> {
    if (!this.context?.getAppState) {
      return false
    }
    const task = findTeammateTaskByAgentId(
      agentId,
      this.context.getAppState().tasks,
    )
    return Boolean(task && task.status === 'running')
  }
}

export function createInProcessBackend(
  options?: InProcessBackendOptions,
): InProcessBackend {
  return new InProcessBackend(options)
}
