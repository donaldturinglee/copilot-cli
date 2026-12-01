import type { AppState } from '../state/app_state_store.js'

/**
 * Parse `@agent-name message` syntax for direct team member messaging.
 */
export function parseDirectMemberMessage(input: string): {
  recipientName: string
  message: string
} | null {
  const match = input.match(/^@([\w-]+)\s+(.+)$/s)
  if (!match) return null

  const [, recipientName, message] = match
  if (!recipientName || !message) return null

  const trimmedMessage = message.trim()
  if (!trimmedMessage) return null

  return { recipientName, message: trimmedMessage }
}

export type DirectMessageResult =
  | { success: true; recipientName: string }
  | {
      success: false
      error: 'no_team_context' | 'unknown_recipient'
      recipientName?: string
    }

type WriteToMailboxFn = (
  recipientName: string,
  message: { from: string; text: string; timestamp: string },
  teamName: string,
) => Promise<void>

type TeamContextLike = {
  teamName: string
  teammates?: Record<string, { name?: string }>
}

function asTeamContextLike(raw: unknown): TeamContextLike | null {
  if (
    typeof raw === 'object' &&
    raw !== null &&
    'teamName' in raw &&
    typeof (raw as { teamName: unknown }).teamName === 'string'
  ) {
    return raw as TeamContextLike
  }
  return null
}

/**
 * Send a direct message to a team member, bypassing the model.
 */
export async function sendDirectMemberMessage(
  recipientName: string,
  message: string,
  teamContext: AppState['teamContext'],
  writeToMailbox?: WriteToMailboxFn,
): Promise<DirectMessageResult> {
  const resolved = asTeamContextLike(teamContext)
  if (!resolved || !writeToMailbox) {
    return { success: false, error: 'no_team_context' }
  }

  const member = Object.values(resolved.teammates ?? {}).find(
    teammate => teammate.name === recipientName,
  )

  if (!member) {
    return { success: false, error: 'unknown_recipient', recipientName }
  }

  await writeToMailbox(
    recipientName,
    {
      from: 'user',
      text: message,
      timestamp: new Date().toISOString(),
    },
    resolved.teamName,
  )

  return { success: true, recipientName }
}
