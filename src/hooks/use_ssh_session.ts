import { useMemo } from 'react'

export type SshSessionInfo = {
  isSsh: boolean
  remoteClientIp: string | null
  sshTty: string | null
}

export function detectSshSession(
  env: NodeJS.ProcessEnv = process.env,
): SshSessionInfo {
  const sshConnection = env.SSH_CONNECTION ?? env.SSH_CLIENT ?? ''
  const sshTty = env.SSH_TTY ?? null
  const isSsh = Boolean(sshConnection.trim() || sshTty)
  const remoteClientIp = sshConnection.trim()
    ? (sshConnection.trim().split(/\s+/)[0] ?? null)
    : null
  return {
    isSsh,
    remoteClientIp,
    sshTty,
  }
}

export function useSshSession(): SshSessionInfo {
  return useMemo(() => detectSshSession(), [])
}
