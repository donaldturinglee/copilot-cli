import { useCallback, useState } from 'react'
import type { TeleportProgressStep } from '../components/teleport_progress.js'
import type { Message } from '../types/message.js'
import { errorMessage } from '../utilities/errors.js'
import { teleportResumeCodeSession } from '../utilities/teleport.js'

export type UseTeleportResumeResult = {
  step: TeleportProgressStep
  messages: Message[]
  branchName: string | undefined
  error: string | null
  resumeSession: (
    sessionId: string,
    opts?: { skipBranchCheckout?: boolean; baseUrl?: string },
  ) => Promise<Message[] | null>
}

export function useTeleportResume(): UseTeleportResumeResult {
  const [step, setStep] = useState<TeleportProgressStep>('validating')
  const [messages, setMessages] = useState<Message[]>([])
  const [branchName, setBranchName] = useState<string | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)

  const resumeSession = useCallback(
    async (
      sessionId: string,
      opts?: { skipBranchCheckout?: boolean; baseUrl?: string },
    ): Promise<Message[] | null> => {
      setError(null)
      setStep('fetching_events')
      try {
        const result = await teleportResumeCodeSession(sessionId, {
          skipBranchCheckout: opts?.skipBranchCheckout,
          baseUrl: opts?.baseUrl,
        })
        if (result.branchError && !opts?.skipBranchCheckout) {
          setStep('checking_out_branch')
        }
        setMessages(result.messages)
        setBranchName(result.branchName ?? undefined)
        setStep('completed')
        return result.messages
      } catch (err) {
        setError(errorMessage(err))
        return null
      }
    },
    [],
  )

  return {
    step,
    messages,
    branchName,
    error,
    resumeSession,
  }
}
