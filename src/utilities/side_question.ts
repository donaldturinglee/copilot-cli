import type { Message } from '../types/message.js'
import {
  getAnthropicApiKey,
  getClaudeAiOauthTokens,
  isUsing3pServices,
} from './auth.js'
import { getDefaultMainLoopModel } from './model/model.js'

export type SideQuestionRequest = {
  question: string
  ephemeral: true
}

export function parseSideQuestion(args: string): SideQuestionRequest | null {
  const question = args.trim()
  if (!question) return null
  return { question, ephemeral: true }
}

export function formatSideQuestionResponse(
  question: string,
  answer: string,
): string {
  return `[btw] Q: ${question}\n${answer.trim()}`
}

export type SideQuestionQueryFn = (
  prompt: string,
  contextText: string,
  model: string,
) => Promise<string>

export type AnswerSideQuestionParams = {
  question: string
  messages?: readonly Message[]
  model?: string
  signal?: AbortSignal
  queryFn?: SideQuestionQueryFn
}

export type AnswerSideQuestionResult = {
  question: string
  answer: string
  fromLiveModel: boolean
}

function extractMessageTextReadOnly(msg: Message): string {
  if (msg.type === 'user') {
    if (msg.isMeta) return ''
    const content = msg.message.content
    if (typeof content === 'string') {
      return content.trim()
    }
    if (Array.isArray(content)) {
      const parts: string[] = []
      for (const block of content) {
        if (block.type === 'text' && block.text.trim()) {
          parts.push(block.text.trim())
        }
      }
      return parts.join(' ')
    }
    return ''
  }

  if (msg.type === 'assistant') {
    const content = msg.message.content
    if (!Array.isArray(content)) return ''
    const parts: string[] = []
    for (const block of content) {
      if (block.type === 'text' && block.text.trim()) {
        parts.push(block.text.trim())
      } else if (block.type === 'tool_use') {
        parts.push(`[tool:${block.name}]`)
      }
    }
    return parts.join(' ')
  }

  return ''
}

export function summarizeRecentTurnsForSideQuestion(
  messages?: readonly Message[],
  maxTurns = 10,
): string {
  if (!messages || messages.length === 0) {
    return ''
  }

  const formattedTurns: string[] = []
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i]!
    if (msg.type !== 'user' && msg.type !== 'assistant') continue
    const text = extractMessageTextReadOnly(msg)
    if (!text) continue
    const roleLabel = msg.type === 'user' ? 'User' : 'Assistant'
    const compact =
      text.length > 500 ? `${text.slice(0, 500)}\u2026` : text
    formattedTurns.push(`${roleLabel}: ${compact}`)
  }

  if (formattedTurns.length === 0) {
    return ''
  }

  return formattedTurns.slice(-maxTurns).join('\n')
}

function hasLiveModelCredentials(): boolean {
  if (process.env.COPILOT_CLI_OFFLINE === '1') {
    return false
  }
  if (process.env.ANTHROPIC_AUTH_TOKEN) {
    return true
  }
  if (isUsing3pServices()) {
    return true
  }
  if (getAnthropicApiKey()) {
    return true
  }
  if (getClaudeAiOauthTokens()?.accessToken) {
    return true
  }
  return false
}

function buildLocalFallbackAnswer(
  question: string,
  messages?: readonly Message[],
): string {
  const safeMessages = messages ?? []
  let userTurns = 0
  let assistantTurns = 0
  const recentTools = new Set<string>()
  let latestSnippet = ''

  for (let i = 0; i < safeMessages.length; i++) {
    const msg = safeMessages[i]!
    if (msg.type === 'user' && !msg.isMeta) {
      userTurns++
      const txt = extractMessageTextReadOnly(msg)
      if (txt) latestSnippet = txt
    } else if (msg.type === 'assistant') {
      assistantTurns++
      if (Array.isArray(msg.message.content)) {
        for (const block of msg.message.content) {
          if (block.type === 'tool_use') {
            recentTools.add(block.name)
          } else if (block.type === 'text' && block.text.trim()) {
            latestSnippet = block.text.trim()
          }
        }
      }
    }
  }

  const contextParts: string[] = [
    `Offline/unauthenticated ephemeral summary (${userTurns} user turn${userTurns === 1 ? '' : 's'}, ${assistantTurns} assistant turn${assistantTurns === 1 ? '' : 's'} in current context).`,
  ]
  if (recentTools.size > 0) {
    contextParts.push(
      `Recent tools used: ${Array.from(recentTools).slice(0, 6).join(', ')}.`,
    )
  }
  if (latestSnippet) {
    const preview =
      latestSnippet.length > 160
        ? `${latestSnippet.slice(0, 160)}\u2026`
        : latestSnippet
    contextParts.push(`Latest context: "${preview}"`)
  }
  contextParts.push(
    `Configure API credentials to receive a live model answer for "${question}" (main conversation history was left untouched).`,
  )
  return contextParts.join(' ')
}

export async function answerSideQuestion(
  params: AnswerSideQuestionParams,
): Promise<AnswerSideQuestionResult> {
  const question = params.question.trim()
  const contextText = summarizeRecentTurnsForSideQuestion(params.messages)
  const resolvedModel = params.model?.trim() || getDefaultMainLoopModel()

  const combinedPrompt = contextText
    ? `Recent conversation context (read-only):\n${contextText}\n\nSide question: ${question}`
    : question

  if (params.queryFn) {
    try {
      const answer = await params.queryFn(
        combinedPrompt,
        contextText,
        resolvedModel,
      )
      if (answer && answer.trim()) {
        return {
          question,
          answer: answer.trim(),
          fromLiveModel: true,
        }
      }
    } catch (err) {
      if (params.signal?.aborted) {
        throw err
      }
    }
  } else if (hasLiveModelCredentials()) {
    try {
      const { sideQuery } = await import('./side_query.js')
      const response = await sideQuery({
        model: resolvedModel,
        system:
          'You are answering a quick ephemeral /btw side question about an ongoing coding session. Answer concisely and directly based on the provided read-only conversation summary without mutating session state.',
        messages: [
          {
            role: 'user',
            content: combinedPrompt,
          },
        ],
        maxTokens: 1024,
        thinking: false,
        signal: params.signal,
        querySource: 'side_question',
      })

      const textAnswer = response.content
        .filter(
          (block): block is Extract<typeof block, { type: 'text' }> =>
            block.type === 'text',
        )
        .map(block => block.text)
        .join('\n')
        .trim()

      if (textAnswer) {
        return {
          question,
          answer: textAnswer,
          fromLiveModel: true,
        }
      }
    } catch (err) {
      if (params.signal?.aborted) {
        throw err
      }
    }
  }

  return {
    question,
    answer: buildLocalFallbackAnswer(question, params.messages),
    fromLiveModel: false,
  }
}
