import { useCallback, useState } from 'react'
import {
  abortOverlaySpeculation,
  acceptOverlaySpeculation,
  type OverlaySpeculationSession,
} from '../services/prompt_suggestion/speculation.js'

export type PromptSuggestionController = {
  visibleSuggestion: string | null
  setCandidateSuggestion: (
    text: string | null,
    speculation?: OverlaySpeculationSession | null,
  ) => void
  acceptWithTab: (currentInput: string) => string | null
  resolveSubmission: (finalInput: string) => Promise<{
    accepted: boolean
    committedFiles: string[]
  }>
}

export function usePromptSuggestion(options: {
  inputValue: string
  isAssistantResponding: boolean
}): PromptSuggestionController {
  const [candidate, setCandidate] = useState<string | null>(null)
  const [speculation, setSpeculation] =
    useState<OverlaySpeculationSession | null>(null)

  const visibleSuggestion =
    options.isAssistantResponding || options.inputValue.length > 0
      ? null
      : candidate

  const setCandidateSuggestion = useCallback(
    (
      text: string | null,
      nextSpec?: OverlaySpeculationSession | null,
    ): void => {
      setCandidate(text)
      setSpeculation(nextSpec ?? null)
    },
    [],
  )

  const acceptWithTab = useCallback(
    (currentInput: string): string | null => {
      if (currentInput.length > 0 || !candidate) {
        return null
      }
      return candidate
    },
    [candidate],
  )

  const resolveSubmission = useCallback(
    async (
      finalInput: string,
    ): Promise<{ accepted: boolean; committedFiles: string[] }> => {
      const activeSpec = speculation
      const matched =
        candidate !== null && finalInput.trim() === candidate.trim()
      setCandidate(null)
      setSpeculation(null)

      if (!activeSpec) {
        return { accepted: matched, committedFiles: [] }
      }
      if (matched) {
        const res = await acceptOverlaySpeculation(activeSpec, finalInput)
        return { accepted: res.committed, committedFiles: res.committedFiles }
      }
      await abortOverlaySpeculation(activeSpec)
      return { accepted: false, committedFiles: [] }
    },
    [candidate, speculation],
  )

  return {
    visibleSuggestion,
    setCandidateSuggestion,
    acceptWithTab,
    resolveSubmission,
  }
}
