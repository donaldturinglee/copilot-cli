import { getClaudeAiOauthTokens } from '../../auth.js'
import { isEnvTruthy } from '../../env_utils.js'
import {
  checkEligibleForRemote,
  checkRemotePreconditions,
  type RemotePreconditionCheckResult,
  type RemotePreconditionIssue,
} from './preconditions.js'
import {
  attachToRemoteSession,
  type BackgroundRemoteSessionHandle,
  createBackgroundRemoteSession,
} from './remote_session.js'

export {
  attachToRemoteSession,
  type BackgroundRemoteSessionHandle,
  checkEligibleForRemote,
  checkRemotePreconditions,
  createBackgroundRemoteSession,
  type RemotePreconditionCheckResult,
  type RemotePreconditionIssue,
}

export function isBackgroundRemoteAvailable(): boolean {
  if (
    isEnvTruthy(process.env.COPILOT_CLI_REMOTE) ||
    isEnvTruthy(process.env.CLAUDE_CODE_REMOTE)
  ) {
    return false
  }
  return Boolean(getClaudeAiOauthTokens()?.accessToken)
}

export const launchBackgroundRemoteSession = createBackgroundRemoteSession
export const resumeBackgroundRemoteSession = attachToRemoteSession
