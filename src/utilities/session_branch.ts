import { randomUUID, type UUID } from 'crypto'
import { mkdir, readFile, writeFile } from 'fs/promises'
import { dirname, join } from 'path'
import {
  getOriginalCwd,
  getSessionId,
  getSessionProjectDir,
  isSessionPersistenceDisabled,
  switchSession,
} from '../bootstrap/state.js'
import type { SessionId } from '../types/ids.js'
import type {
  ContentReplacementEntry,
  CustomTitleMessage,
  Entry,
  LastPromptMessage,
  TranscriptMessage,
} from '../types/logs.js'
import type { Message, UserMessage } from '../types/message.js'
import { parseJsonl } from './json.js'
import { isCompactBoundaryMessage } from './messages.js'
import {
  adoptResumedSessionFile,
  cacheSessionTitle,
  getProjectDir,
  getTranscriptPathForSession,
  isChainParticipant,
  resetSessionFilePointer,
} from './session_storage.js'
import { jsonStringify } from './slow_operations.js'

export type ForkConversationSessionParams = {
  messages: readonly Message[]
  branchName?: string
  parentSessionId?: string
  switchToFork?: boolean
}

export type ForkConversationSessionResult = {
  branchSessionId: UUID
  parentSessionId: string
  branchTitle: string
  messageCount: number
  transcriptPath: string | null
}

type BranchedTranscriptMessage = TranscriptMessage & {
  parentSessionId: string
  forkedFrom: {
    sessionId: string
    messageUuid: UUID
  }
}

function extractPromptSnippet(msg: UserMessage): string | undefined {
  if (msg.isMeta || msg.isCompactSummary) return undefined
  const content = msg.message.content
  let raw = ''
  if (typeof content === 'string') {
    raw = content
  } else if (Array.isArray(content)) {
    if (content.some(block => block.type === 'tool_result')) {
      return undefined
    }
    raw = content
      .filter(
        (block): block is { type: 'text'; text: string } =>
          block.type === 'text',
      )
      .map(block => block.text)
      .join(' ')
  }
  const normalized = raw.replace(/\s+/g, ' ').trim()
  if (!normalized) return undefined
  return normalized.length > 160
    ? `${normalized.slice(0, 160)}\u2026`
    : normalized
}

function deriveDefaultBranchTitle(
  messages: readonly Message[],
  branchSessionId: UUID,
): string {
  for (const msg of messages) {
    if (msg.type === 'user') {
      const snippet = extractPromptSnippet(msg)
      if (snippet) {
        const shortBase =
          snippet.length > 60 ? `${snippet.slice(0, 60)}\u2026` : snippet
        return `${shortBase} (Branch)`
      }
    }
  }
  return `branch-${branchSessionId.slice(0, 8)}`
}

function getMacroVersion(): string {
  const macroGlobal = (
    globalThis as unknown as { MACRO?: { VERSION?: string } }
  ).MACRO
  return macroGlobal?.VERSION ?? '0.0.1'
}

export async function forkConversationSession(
  params: ForkConversationSessionParams,
): Promise<ForkConversationSessionResult> {
  const parentSessionId = params.parentSessionId ?? getSessionId()
  const branchSessionId = randomUUID() as UUID
  const explicitTitle = params.branchName?.trim()
  const branchTitle =
    explicitTitle && explicitTitle.length > 0
      ? explicitTitle
      : deriveDefaultBranchTitle(params.messages, branchSessionId)

  const chainMessages = params.messages.filter(isChainParticipant)

  if (isSessionPersistenceDisabled()) {
    if (params.switchToFork !== false) {
      resetSessionFilePointer()
      switchSession(
        branchSessionId as unknown as SessionId,
        getSessionProjectDir(),
      )
      cacheSessionTitle(branchTitle)
    }
    return {
      branchSessionId,
      parentSessionId,
      branchTitle,
      messageCount: chainMessages.length,
      transcriptPath: null,
    }
  }

  const effectiveSessionDir =
    getSessionProjectDir() ?? getProjectDir(getOriginalCwd())
  const transcriptPath = join(effectiveSessionDir, `${branchSessionId}.jsonl`)

  const cwd = getOriginalCwd()
  const version = getMacroVersion()
  const userType = process.env.USER_TYPE ?? 'external'
  const entrypoint = process.env.COPILOT_CLI_ENTRYPOINT

  const lines: string[] = []
  let previousParentUuid: UUID | null = null
  let lastPrompt: string | undefined

  for (const msg of chainMessages) {
    if (msg.type === 'user') {
      const snippet = extractPromptSnippet(msg)
      if (snippet) {
        lastPrompt = snippet
      }
    }

    const isBoundary = isCompactBoundaryMessage(msg)
    const parentUuid: UUID | null = isBoundary ? null : previousParentUuid
    const logicalParentUuid: UUID | undefined = isBoundary
      ? (msg.logicalParentUuid ?? previousParentUuid ?? undefined)
      : undefined
    const timestamp = msg.timestamp || new Date().toISOString()

    const branchedEntry: BranchedTranscriptMessage = {
      ...(msg as Message),
      timestamp,
      parentUuid,
      ...(logicalParentUuid !== undefined ? { logicalParentUuid } : {}),
      isSidechain: false,
      userType,
      ...(entrypoint ? { entrypoint } : {}),
      cwd,
      sessionId: branchSessionId,
      version,
      parentSessionId,
      forkedFrom: {
        sessionId: parentSessionId,
        messageUuid: msg.uuid,
      },
    }

    lines.push(jsonStringify(branchedEntry))
    previousParentUuid = msg.uuid
  }

  // Carry forward any persisted content-replacement records from the parent transcript
  try {
    const parentPath = getTranscriptPathForSession(parentSessionId)
    const parentBuf = await readFile(parentPath)
    if (parentBuf.length > 0) {
      const parentEntries = parseJsonl<Entry>(parentBuf)
      const replacements = parentEntries
        .filter(
          (entry): entry is ContentReplacementEntry =>
            entry.type === 'content-replacement' &&
            entry.sessionId === parentSessionId,
        )
        .flatMap(entry => entry.replacements)

      if (replacements.length > 0) {
        const replacementEntry: ContentReplacementEntry = {
          type: 'content-replacement',
          sessionId: branchSessionId,
          replacements,
        }
        lines.push(jsonStringify(replacementEntry))
      }
    }
  } catch {
    // Parent session may only exist in memory so far — safe to ignore
  }

  if (lastPrompt) {
    const lastPromptEntry: LastPromptMessage = {
      type: 'last-prompt',
      sessionId: branchSessionId,
      lastPrompt,
    }
    lines.push(jsonStringify(lastPromptEntry))
  }

  const titleEntry: CustomTitleMessage = {
    type: 'custom-title',
    sessionId: branchSessionId,
    customTitle: branchTitle,
  }
  lines.push(jsonStringify(titleEntry))

  await mkdir(dirname(transcriptPath), { recursive: true, mode: 0o700 })
  await writeFile(transcriptPath, `${lines.join('\n')}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  })

  if (params.switchToFork !== false) {
    resetSessionFilePointer()
    switchSession(
      branchSessionId as unknown as SessionId,
      getSessionProjectDir(),
    )
    cacheSessionTitle(branchTitle)
    adoptResumedSessionFile()
  }

  return {
    branchSessionId,
    parentSessionId,
    branchTitle,
    messageCount: chainMessages.length,
    transcriptPath,
  }
}
