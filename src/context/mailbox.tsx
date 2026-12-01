import React, { createContext, useContext, useMemo } from 'react'
import { Mailbox } from '../utilities/mailbox.js'

const MailboxContext = createContext<Mailbox | undefined>(undefined)

export interface MailboxProviderProps {
  children: React.ReactNode
}

/**
 * Provides an in-memory reactive `Mailbox` instance to descendant REPL components.
 */
export function MailboxProvider({
  children,
}: MailboxProviderProps): React.ReactNode {
  const mailbox = useMemo(() => new Mailbox(), [])
  return (
    <MailboxContext.Provider value={mailbox}>
      {children}
    </MailboxContext.Provider>
  )
}

/**
 * Returns the active `Mailbox` from `<MailboxProvider>`.
 */
export function useMailbox(): Mailbox {
  const mailbox = useContext(MailboxContext)
  if (!mailbox) {
    throw new Error('useMailbox must be used within a MailboxProvider')
  }
  return mailbox
}

/**
 * Returns the active `Mailbox` if inside `<MailboxProvider>`, or `undefined`.
 */
export function useOptionalMailbox(): Mailbox | undefined {
  return useContext(MailboxContext)
}
