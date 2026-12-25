import { getGlobalConfig } from '../utilities/config.js'
import { execFileNoThrow } from '../utilities/exec_file_no_throw.js'
import { logEvent } from './analytics/index.js'

export type NotificationOptions = {
  message: string
  title?: string
  notificationType: string
}

export type TerminalNotificationAdapter = {
  notifyITerm2?: (opts: { message: string; title?: string }) => void
  notifyKitty?: (opts: { message: string; title: string; id: number }) => void
  notifyGhostty?: (opts: { message: string; title: string }) => void
  notifyBell?: () => void
}

const DEFAULT_TITLE = 'Copilot CLI'

export async function sendNotification(
  notif: NotificationOptions,
  terminal?: TerminalNotificationAdapter,
): Promise<string> {
  const config = getGlobalConfig()
  const channel = config.preferredNotifChannel ?? 'auto'
  const title = notif.title || DEFAULT_TITLE

  let methodUsed = 'none'
  try {
    if (channel === 'notifications_disabled') {
      methodUsed = 'disabled'
    } else if (channel === 'terminal_bell') {
      if (terminal?.notifyBell) terminal.notifyBell()
      else process.stdout.write('\x07')
      methodUsed = 'terminal_bell'
    } else if (channel === 'iterm2' && terminal?.notifyITerm2) {
      terminal.notifyITerm2({ message: notif.message, title })
      methodUsed = 'iterm2'
    } else if (channel === 'kitty' && terminal?.notifyKitty) {
      terminal.notifyKitty({
        message: notif.message,
        title,
        id: Math.floor(Math.random() * 10_000),
      })
      methodUsed = 'kitty'
    } else if (channel === 'ghostty' && terminal?.notifyGhostty) {
      terminal.notifyGhostty({ message: notif.message, title })
      methodUsed = 'ghostty'
    } else if (channel === 'auto') {
      const termProg = process.env.TERM_PROGRAM ?? ''
      if (termProg === 'iTerm.app' && terminal?.notifyITerm2) {
        terminal.notifyITerm2({ message: notif.message, title })
        methodUsed = 'iterm2'
      } else if (termProg === 'ghostty' && terminal?.notifyGhostty) {
        terminal.notifyGhostty({ message: notif.message, title })
        methodUsed = 'ghostty'
      } else if (process.platform === 'darwin') {
        const res = await execFileNoThrow('osascript', [
          '-e',
          `display notification ${JSON.stringify(notif.message)} with title ${JSON.stringify(title)}`,
        ])
        methodUsed = res.code === 0 ? 'osascript' : 'terminal_bell'
      } else if (terminal?.notifyBell) {
        terminal.notifyBell()
        methodUsed = 'terminal_bell'
      }
    }
  } catch {
    methodUsed = 'error'
  }

  logEvent('copilot_notification_sent', {
    disabled: methodUsed === 'disabled',
  })
  return methodUsed
}
