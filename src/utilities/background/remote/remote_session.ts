import { getRemoteSessionUrl } from '../../../constants/product.js'
import { resolveOrganizationUuid } from '../../../services/api/session_ingress.js'
import {
  createRemoteSessionConfig,
  type RemoteSessionCallbacks,
  RemoteSessionManager,
} from '../../../remote/remote_session_manager.js'
import { getClaudeAiOauthTokens } from '../../auth.js'
import {
  createRemoteSession,
  type CreateRemoteSessionOptions,
} from '../../teleport.js'

export type BackgroundRemoteSessionHandle = {
  sessionId: string
  title: string
  sessionUrl: string
  manager: RemoteSessionManager
}

export async function createBackgroundRemoteSession(
  options: CreateRemoteSessionOptions,
  callbacks: RemoteSessionCallbacks,
): Promise<BackgroundRemoteSessionHandle> {
  const tokens = getClaudeAiOauthTokens()
  if (!tokens?.accessToken) {
    throw new Error('Claude.ai OAuth token required for background remote session.')
  }
  const orgUuid = resolveOrganizationUuid()
  if (!orgUuid) {
    throw new Error('Organization UUID required for background remote session.')
  }

  const created = await createRemoteSession(options)
  const config = createRemoteSessionConfig(
    created.id,
    tokens.accessToken,
    orgUuid,
    Boolean(options.initialMessage),
  )
  const manager = new RemoteSessionManager(config, callbacks)
  manager.connect()

  return {
    sessionId: created.id,
    title: created.title,
    sessionUrl: getRemoteSessionUrl(created.id),
    manager,
  }
}

export function attachToRemoteSession(
  sessionId: string,
  title: string,
  callbacks: RemoteSessionCallbacks,
): BackgroundRemoteSessionHandle {
  const tokens = getClaudeAiOauthTokens()
  const orgUuid = resolveOrganizationUuid()
  if (!tokens?.accessToken || !orgUuid) {
    throw new Error('Authentication required to attach to remote session.')
  }
  const config = createRemoteSessionConfig(
    sessionId,
    tokens.accessToken,
    orgUuid,
    false,
  )
  const manager = new RemoteSessionManager(config, callbacks)
  manager.connect()
  return {
    sessionId,
    title,
    sessionUrl: getRemoteSessionUrl(sessionId),
    manager,
  }
}
