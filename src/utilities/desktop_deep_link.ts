import { getSessionId } from '../bootstrap/state.js'
import { getCwd } from './cwd.js'

export function buildDesktopDeepLink(
  sessionId: string = getSessionId(),
  cwd: string = getCwd(),
): string {
  const protocol =
    process.env.NODE_ENV === 'development' ? 'claude-dev' : 'claude'
  const url = new URL(`${protocol}://resume`)
  url.searchParams.set('session', sessionId)
  url.searchParams.set('cwd', cwd)
  return url.toString()
}
