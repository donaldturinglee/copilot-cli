/**
 * `SendMessageTool` (`SendMessage`):
 * Unified messaging tool supporting:
 * - Direct teammate messaging (`to: "alice"` or `to: "alice@team"`)
 * - Team-wide broadcast (`to: "*"` or `type: "broadcast"`)
 * - Graceful shutdown handshake (`shutdown_request` & `shutdown_response`)
 * - Plan approval responses (`plan_approval_response`)
 * - Pluggable `registerAgentMessageResumer` callback so `AgentTool` background
 *   agents can be resumed cleanly without circular imports!
 */

import type { ToolResultBlockParam } from '@anthropic-ai/sdk/resources/messages.mjs'
import { z } from 'zod/v4'
import { DEFAULT_MAX_RESULT_SIZE_CHARS } from '../../constants/tool_limits.js'
import {
  findTeammateTaskByAgentId,
  requestTeammateShutdown,
} from '../../tasks/in_process_teammate_task/in_process_teammate_task.js'
import { buildTool, type ToolUseContext } from '../../tool.js'
import { lazySchema } from '../../utilities/lazy_schema.js'
import {
  formatAgentId,
  generateRequestId,
  parseAddress,
} from '../../utilities/peer_address.js'
import { jsonStringify } from '../../utilities/slow_operations.js'
import { TEAM_LEAD_NAME } from '../../utilities/swarm/constants.js'
import {
  getAppStateTeamContext,
  readTeamFileAsync,
  sanitizeName,
  setMemberMode,
} from '../../utilities/swarm/team_helpers.js'
import {
  getAgentName,
  getTeammateColor,
  getTeamName,
} from '../../utilities/teammate.js'
import {
  getTeammateContext,
  isInProcessTeammate,
} from '../../utilities/teammate_context.js'
import {
  broadcastToMailbox,
  createShutdownApprovedMessage,
  createShutdownRejectedMessage,
  createShutdownRequestMessage,
  writeToMailbox,
} from '../../utilities/teammate_mailbox.js'
import { SEND_MESSAGE_TOOL_NAME } from './constants.js'
import {
  getSendMessagePrompt,
  SEND_MESSAGE_TOOL_DESCRIPTION,
} from './prompt.js'
import {
  renderSendMessageResultMessage,
  renderSendMessageUseMessage,
} from './ui.js'

export type AgentMessageResumerParams = {
  agentId: string
  message: string
  summary?: string
  context: ToolUseContext
}

export type AgentMessageResumerResult = {
  resumed: boolean
  agentId: string
  status?: 'queued' | 'resumed'
  message?: string
}

export type AgentMessageResumerFn = (
  params: AgentMessageResumerParams,
) => Promise<AgentMessageResumerResult | null>

let registeredAgentResumer: AgentMessageResumerFn | null = null

export function registerAgentMessageResumer(
  resumer: AgentMessageResumerFn | null,
): void {
  registeredAgentResumer = resumer
}

export function getAgentMessageResumer(): AgentMessageResumerFn | null {
  return registeredAgentResumer
}

const StructuredShutdownRequestSchema = z.object({
  type: z.literal('shutdown_request'),
  reason: z.string().optional(),
})

const StructuredShutdownResponseSchema = z.object({
  type: z.literal('shutdown_response'),
  request_id: z.string(),
  approve: z.boolean(),
  reason: z.string().optional(),
})

const StructuredPlanApprovalResponseSchema = z.object({
  type: z.literal('plan_approval_response'),
  request_id: z.string(),
  approve: z.boolean(),
  feedback: z.string().optional(),
})

const StructuredMessagePayloadSchema = z.discriminatedUnion('type', [
  StructuredShutdownRequestSchema,
  StructuredShutdownResponseSchema,
  StructuredPlanApprovalResponseSchema,
])

const inputSchema = lazySchema(() =>
  z.object({
    type: z
      .enum([
        'message',
        'broadcast',
        'shutdown_request',
        'shutdown_response',
        'plan_approval_response',
      ])
      .optional()
      .describe(
        'Optional explicit message kind (defaults to inferred from `to` and `message`).',
      ),
    to: z
      .string()
      .optional()
      .describe(
        'Target recipient: teammate name, "member@team", "*" for broadcast, or background agent ID.',
      ),
    recipient: z
      .string()
      .optional()
      .describe('Alias for `to` for backward compatibility.'),
    message: z
      .union([z.string(), StructuredMessagePayloadSchema])
      .optional()
      .describe('Plaintext message body or structured protocol object.'),
    content: z
      .string()
      .optional()
      .describe('Alias for plaintext `message`.'),
    summary: z
      .string()
      .optional()
      .describe('Short 5-10 word preview summary of the message.'),
    request_id: z
      .string()
      .optional()
      .describe('Protocol request ID for shutdown_response or plan_approval_response.'),
    approve: z
      .boolean()
      .optional()
      .describe('Whether to approve a shutdown_request or plan_approval_request.'),
    reason: z
      .string()
      .optional()
      .describe('Optional reason for shutdown_request or shutdown_response.'),
    feedback: z
      .string()
      .optional()
      .describe('Optional feedback for plan_approval_response.'),
  }),
)

export type SendMessageInput = z.infer<ReturnType<typeof inputSchema>>

export type SendMessageOutput = {
  success: boolean
  message: string
  routing?: {
    sender: string
    senderColor?: string
    target: string
    targetColor?: string
    summary?: string
    content?: string
  }
  request_id?: string
  target?: string
  recipients?: string[]
  resumedAgentId?: string
}

type NormalizedSendAction =
  | {
      kind: 'direct'
      to: string
      text: string
      summary?: string
    }
  | {
      kind: 'broadcast'
      text: string
      summary?: string
    }
  | {
      kind: 'shutdown_request'
      to: string
      reason?: string
    }
  | {
      kind: 'shutdown_response'
      to: string
      requestId: string
      approve: boolean
      reason?: string
    }
  | {
      kind: 'plan_approval_response'
      to: string
      requestId: string
      approve: boolean
      feedback?: string
    }

function normalizeInput(input: SendMessageInput): NormalizedSendAction {
  const rawTarget = (input.to ?? input.recipient ?? '').trim()

  if (typeof input.message === 'object' && input.message !== null) {
    const structured = input.message
    if (structured.type === 'shutdown_request') {
      if (!rawTarget || rawTarget === '*') {
        throw new Error(
          'shutdown_request requires a specific target teammate name in `to` (cannot be empty or "*").',
        )
      }
      return {
        kind: 'shutdown_request',
        to: rawTarget,
        reason: structured.reason ?? input.reason,
      }
    }
    if (structured.type === 'shutdown_response') {
      return {
        kind: 'shutdown_response',
        to: rawTarget || TEAM_LEAD_NAME,
        requestId: structured.request_id,
        approve: structured.approve,
        reason: structured.reason ?? input.reason,
      }
    }
    if (structured.type === 'plan_approval_response') {
      if (!rawTarget || rawTarget === '*') {
        throw new Error(
          'plan_approval_response requires the requesting teammate name in `to`.',
        )
      }
      return {
        kind: 'plan_approval_response',
        to: rawTarget,
        requestId: structured.request_id,
        approve: structured.approve,
        feedback: structured.feedback ?? input.feedback,
      }
    }
  }

  const textBody =
    typeof input.message === 'string' ? input.message : (input.content ?? '')

  if (input.type === 'shutdown_request') {
    if (!rawTarget || rawTarget === '*') {
      throw new Error(
        'shutdown_request requires a specific target teammate name in `to` or `recipient`.',
      )
    }
    return {
      kind: 'shutdown_request',
      to: rawTarget,
      reason: input.reason ?? (textBody || undefined),
    }
  }

  if (input.type === 'shutdown_response') {
    if (!input.request_id) {
      throw new Error('shutdown_response requires `request_id`.')
    }
    if (typeof input.approve !== 'boolean') {
      throw new Error('shutdown_response requires boolean `approve`.')
    }
    return {
      kind: 'shutdown_response',
      to: rawTarget || TEAM_LEAD_NAME,
      requestId: input.request_id,
      approve: input.approve,
      reason: input.reason ?? (textBody || undefined),
    }
  }

  if (input.type === 'plan_approval_response') {
    if (!rawTarget || rawTarget === '*') {
      throw new Error(
        'plan_approval_response requires the requesting teammate name in `to` or `recipient`.',
      )
    }
    if (!input.request_id) {
      throw new Error('plan_approval_response requires `request_id`.')
    }
    if (typeof input.approve !== 'boolean') {
      throw new Error('plan_approval_response requires boolean `approve`.')
    }
    return {
      kind: 'plan_approval_response',
      to: rawTarget,
      requestId: input.request_id,
      approve: input.approve,
      feedback: input.feedback ?? (textBody || undefined),
    }
  }

  if (input.type === 'broadcast' || rawTarget === '*') {
    if (!textBody.trim()) {
      throw new Error('Broadcast message text cannot be empty.')
    }
    return {
      kind: 'broadcast',
      text: textBody,
      summary: input.summary,
    }
  }

  if (!rawTarget) {
    throw new Error('`to` (recipient) is required.')
  }
  if (!textBody.trim()) {
    throw new Error('Message content cannot be empty.')
  }

  return {
    kind: 'direct',
    to: rawTarget,
    text: textBody,
    summary: input.summary,
  }
}

function resolveSenderAndTeam(
  context: ToolUseContext,
  explicitTeamFromAddress?: string,
): {
  senderName: string
  senderColor: string | undefined
  teamName: string | undefined
} {
  const tmCtx = getTeammateContext()
  const appTeam = getAppStateTeamContext(context.getAppState?.())

  const senderName =
    tmCtx?.agentName ??
    getAgentName() ??
    appTeam?.selfAgentName ??
    TEAM_LEAD_NAME

  const senderColor = tmCtx?.color ?? getTeammateColor()

  const rawTeam =
    explicitTeamFromAddress ??
    tmCtx?.teamName ??
    getTeamName() ??
    appTeam?.teamName

  return {
    senderName,
    senderColor,
    teamName: rawTeam ? sanitizeName(rawTeam) : undefined,
  }
}

async function resolveTargetColor(
  teamName: string | undefined,
  recipientName: string,
): Promise<string | undefined> {
  if (!teamName) {
    return undefined
  }
  const teamFile = await readTeamFileAsync(teamName)
  return teamFile?.members.find(m => m.name === recipientName)?.color
}

export const SendMessageTool = buildTool<SendMessageInput, SendMessageOutput>({
  name: SEND_MESSAGE_TOOL_NAME,
  searchHint:
    'send message to teammate, broadcast to team, shutdown teammate, or resume agent',
  maxResultSizeChars: DEFAULT_MAX_RESULT_SIZE_CHARS,

  get inputSchema() {
    return inputSchema()
  },

  isEnabled: () => true,
  isConcurrencySafe: () => true,
  isReadOnly: () => false,
  isDestructive: () => false,

  userFacingName() {
    return 'SendMessage'
  },

  async description() {
    return SEND_MESSAGE_TOOL_DESCRIPTION
  },

  async prompt() {
    return getSendMessagePrompt()
  },

  async checkPermissions(input) {
    return {
      behavior: 'allow',
      updatedInput: input,
    }
  },

  renderToolUseMessage(input) {
    return renderSendMessageUseMessage(input)
  },

  renderToolResultMessage(output) {
    return renderSendMessageResultMessage(output)
  },

  mapToolResultToToolResultBlockParam(
    content: SendMessageOutput,
    toolUseID: string,
  ): ToolResultBlockParam {
    return {
      tool_use_id: toolUseID,
      type: 'tool_result',
      content: jsonStringify(content, null, 2),
    }
  },

  async call(input: SendMessageInput, context: ToolUseContext) {
    const action = normalizeInput(input)

    if (action.kind === 'broadcast') {
      const { senderName, senderColor, teamName } =
        resolveSenderAndTeam(context)
      if (!teamName) {
        throw new Error(
          'Cannot broadcast: no active team context found. Create a team with TeamCreate or specify a direct recipient.',
        )
      }

      const recipients = await broadcastToMailbox(teamName, {
        from: senderName,
        text: action.text,
        timestamp: new Date().toISOString(),
        color: senderColor,
        summary: action.summary,
      })

      return {
        data: {
          success: true,
          message:
            recipients.length > 0
              ? `Message broadcast to ${recipients.length} teammate(s): ${recipients.join(', ')}`
              : 'No teammates available to receive broadcast.',
          recipients,
          routing: {
            sender: senderName,
            senderColor,
            target: '*',
            summary: action.summary,
            content: action.text,
          },
        },
      }
    }

    if (action.kind === 'shutdown_request') {
      const parsed = parseAddress(action.to)
      const explicitTeam =
        parsed.type === 'teammate' ? parsed.teamName : undefined
      const recipientName =
        parsed.type === 'teammate' ? parsed.memberName : action.to

      const { senderName, senderColor, teamName } = resolveSenderAndTeam(
        context,
        explicitTeam,
      )
      if (!teamName) {
        throw new Error(
          'Cannot send shutdown_request: no active team found.',
        )
      }
      if (recipientName === senderName) {
        throw new Error('Cannot send shutdown_request to yourself.')
      }

      const requestId = generateRequestId('shutdown', recipientName)
      const payload = createShutdownRequestMessage({
        requestId,
        from: senderName,
        reason: action.reason,
      })

      // Mark shutdownRequested on in-process task if present
      const appState = context.getAppState?.()
      if (appState && context.setAppState) {
        const agentId = formatAgentId(recipientName, teamName)
        const task = findTeammateTaskByAgentId(agentId, appState.tasks)
        if (task) {
          requestTeammateShutdown(task.id, context.setAppState)
        }
      }

      await writeToMailbox(
        recipientName,
        {
          from: senderName,
          text: jsonStringify(payload),
          timestamp: payload.timestamp,
          color: senderColor,
          summary: 'Shutdown request',
        },
        teamName,
      )

      return {
        data: {
          success: true,
          message: `Shutdown request sent to ${recipientName} (request_id: ${requestId}).`,
          request_id: requestId,
          target: recipientName,
        },
      }
    }

    if (action.kind === 'shutdown_response') {
      const parsed = parseAddress(action.to)
      const explicitTeam =
        parsed.type === 'teammate' ? parsed.teamName : undefined
      const recipientName =
        parsed.type === 'teammate' ? parsed.memberName : action.to

      const { senderName, senderColor, teamName } = resolveSenderAndTeam(
        context,
        explicitTeam,
      )
      if (!teamName) {
        throw new Error(
          'Cannot send shutdown_response: no active team found.',
        )
      }

      if (action.approve) {
        const teamFile = await readTeamFileAsync(teamName)
        const selfMember = teamFile?.members.find(m => m.name === senderName)
        const approvedMsg = createShutdownApprovedMessage({
          requestId: action.requestId,
          from: senderName,
          paneId: selfMember?.tmuxPaneId || undefined,
          backendType: selfMember?.backendType,
        })

        await writeToMailbox(
          recipientName,
          {
            from: senderName,
            text: jsonStringify(approvedMsg),
            timestamp: approvedMsg.timestamp,
            color: senderColor,
            summary: 'Shutdown approved',
          },
          teamName,
        )

        // If running inside an in-process teammate, abort only this teammate's lifecycle controller
        if (isInProcessTeammate()) {
          const tmCtx = getTeammateContext()
          setImmediate(() => {
            tmCtx?.abortController?.abort()
          })
        }

        return {
          data: {
            success: true,
            message: `Shutdown approved (request_id: ${action.requestId}). Shutting down teammate ${senderName}.`,
            request_id: action.requestId,
            target: recipientName,
          },
        }
      }

      const rejectedMsg = createShutdownRejectedMessage({
        requestId: action.requestId,
        from: senderName,
        reason: action.reason ?? 'Teammate still has work in progress',
      })

      await writeToMailbox(
        recipientName,
        {
          from: senderName,
          text: jsonStringify(rejectedMsg),
          timestamp: rejectedMsg.timestamp,
          color: senderColor,
          summary: 'Shutdown rejected',
        },
        teamName,
      )

      return {
        data: {
          success: true,
          message: `Shutdown rejected (request_id: ${action.requestId}).`,
          request_id: action.requestId,
          target: recipientName,
        },
      }
    }

    if (action.kind === 'plan_approval_response') {
      const parsed = parseAddress(action.to)
      const explicitTeam =
        parsed.type === 'teammate' ? parsed.teamName : undefined
      const recipientName =
        parsed.type === 'teammate' ? parsed.memberName : action.to

      const { senderName, senderColor, teamName } = resolveSenderAndTeam(
        context,
        explicitTeam,
      )
      if (!teamName) {
        throw new Error(
          'Cannot send plan_approval_response: no active team found.',
        )
      }

      const permissionMode = 'default' as const
      if (action.approve) {
        setMemberMode(teamName, recipientName, permissionMode)
      }

      const payload = {
        type: 'plan_approval_response' as const,
        requestId: action.requestId,
        approved: action.approve,
        feedback: action.feedback,
        timestamp: new Date().toISOString(),
        permissionMode: action.approve ? permissionMode : undefined,
      }

      await writeToMailbox(
        recipientName,
        {
          from: senderName,
          text: jsonStringify(payload),
          timestamp: payload.timestamp,
          color: senderColor,
          summary: action.approve ? 'Plan approved' : 'Plan revision requested',
        },
        teamName,
      )

      return {
        data: {
          success: true,
          message: action.approve
            ? `Plan approved for ${recipientName}.`
            : `Plan rejected with feedback sent to ${recipientName}.`,
          request_id: action.requestId,
          target: recipientName,
        },
      }
    }

    // Direct message (`action.kind === 'direct'`):
    // 1. Check if `to` addresses a background `AgentTool` agent via pluggable resumer
    const parsedAddr = parseAddress(action.to)
    if (parsedAddr.type === 'uds' || parsedAddr.type === 'bridge') {
      throw new Error(
        `Peer scheme "${parsedAddr.type}:" is not supported by local swarm mailbox.`,
      )
    }

    const explicitTeam =
      parsedAddr.type === 'teammate' ? parsedAddr.teamName : undefined
    const candidateName =
      parsedAddr.type === 'teammate'
        ? parsedAddr.memberName
        : parsedAddr.type === 'agentId'
          ? parsedAddr.agentId
          : action.to

    const { senderName, senderColor, teamName } = resolveSenderAndTeam(
      context,
      explicitTeam,
    )

    // Determine whether target is a known team member or a background agent ID
    let isKnownTeamMember = false
    if (teamName && parsedAddr.type === 'teammate') {
      if (candidateName === TEAM_LEAD_NAME) {
        isKnownTeamMember = true
      } else {
        const teamFile = await readTeamFileAsync(teamName)
        if (teamFile?.members.some(m => m.name === candidateName)) {
          isKnownTeamMember = true
        }
      }
    }

    if (!isKnownTeamMember && registeredAgentResumer) {
      const resumeResult = await registeredAgentResumer({
        agentId: action.to,
        message: action.text,
        summary: action.summary,
        context,
      })
      if (resumeResult?.resumed) {
        return {
          data: {
            success: true,
            message:
              resumeResult.message ??
              `Sent message to agent ${resumeResult.agentId} (${resumeResult.status ?? 'resumed'}).`,
            resumedAgentId: resumeResult.agentId,
            target: resumeResult.agentId,
          },
        }
      }
    }

    if (!teamName) {
      throw new Error(
        `Cannot route message to "${action.to}": no active team found and no matching background agent could be resumed.`,
      )
    }

    if (candidateName === senderName && !explicitTeam) {
      throw new Error('Cannot send a teammate message to yourself.')
    }

    const targetColor = await resolveTargetColor(teamName, candidateName)

    await writeToMailbox(
      candidateName,
      {
        from: senderName,
        text: action.text,
        timestamp: new Date().toISOString(),
        color: senderColor,
        summary: action.summary,
      },
      teamName,
    )

    return {
      data: {
        success: true,
        message: `Message sent to ${candidateName}'s inbox`,
        target: candidateName,
        routing: {
          sender: senderName,
          senderColor,
          target: candidateName,
          targetColor,
          summary: action.summary,
          content: action.text,
        },
      },
    }
  },
})
