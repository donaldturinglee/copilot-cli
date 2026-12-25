import {
  logEvent,
  type VerifiedNonSensitiveAnalyticsMetadata,
} from '../../services/analytics/index.js'
import {
  refreshOauthToken,
  shouldUseClaudeAiAuth,
  storeOauthAccountInfo,
} from '../../services/oauth/client.js'
import { getOauthProfileFromOauthToken } from '../../services/oauth/get_oauth_profile.js'
import { OauthService } from '../../services/oauth/index.js'
import type { OauthTokens } from '../../services/oauth/types.js'
import {
  clearAllAuthCaches,
  createAndStoreApiKey,
  getAnthropicApiKeyWithSource,
  getAuthTokenSource,
  getOauthAccountInfo,
  getSubscriptionType,
  isUsing3pServices,
  logout,
  saveOauthTokensIfNeeded,
  validateForceLoginOrg,
} from '../../utilities/auth.js'
import { saveGlobalConfig } from '../../utilities/config.js'
import { isRunningOnHomespace } from '../../utilities/env_utils.js'
import { errorMessage } from '../../utilities/errors.js'
import { logError } from '../../utilities/log.js'
import {
  getApiProvider,
  getProviderBaseUrl,
  hasProviderCredentials,
  isAnthropicProvider,
  isLocalProvider,
} from '../../utilities/model/providers.js'
import { getInitialSettings } from '../../utilities/settings/settings.js'
import { jsonStringify } from '../../utilities/slow_operations.js'

export async function installOAuthTokens(tokens: OauthTokens): Promise<void> {
  await logout()

  const profile =
    tokens.profile ?? (await getOauthProfileFromOauthToken(tokens.accessToken))
  if (profile) {
    storeOauthAccountInfo({
      accountUuid: profile.account.uuid,
      emailAddress: profile.account.email,
      organizationUuid: profile.organization?.uuid,
      displayName: profile.account.display_name || undefined,
      hasExtraUsageEnabled:
        profile.organization?.has_extra_usage_enabled ?? undefined,
      billingType: profile.organization?.billing_type ?? undefined,
      subscriptionCreatedAt:
        profile.organization?.subscription_created_at ?? undefined,
      accountCreatedAt: profile.account.created_at,
    })
  } else if (tokens.tokenAccount) {
    storeOauthAccountInfo({
      accountUuid: tokens.tokenAccount.uuid,
      emailAddress: tokens.tokenAccount.emailAddress,
      organizationUuid: tokens.tokenAccount.organizationUuid,
    })
  }

  const storageResult = saveOauthTokensIfNeeded(tokens)
  clearAllAuthCaches()

  if (storageResult.warning) {
    logEvent('copilot_oauth_storage_warning', {
      warning: storageResult.warning as VerifiedNonSensitiveAnalyticsMetadata,
    })
  }

  if (!shouldUseClaudeAiAuth(tokens.scopes)) {
    const apiKey = await createAndStoreApiKey(tokens.accessToken)
    if (!apiKey) {
      throw new Error(
        'Unable to create API key. The server accepted the request but did not return a key.',
      )
    }
  }
}

export async function authLogin({
  email,
  sso,
  console: useConsole,
  claudeai,
}: {
  email?: string
  sso?: boolean
  console?: boolean
  claudeai?: boolean
}): Promise<void> {
  if (useConsole && claudeai) {
    process.stderr.write(
      'Error: --console and --claudeai cannot be used together.\n',
    )
    process.exit(1)
  }

  const settings = getInitialSettings()
  const loginWithClaudeAi = settings.forceLoginMethod
    ? settings.forceLoginMethod === 'claudeai'
    : !useConsole
  const orgUuid = settings.forceLoginOrgUUID

  const envRefreshToken =
    process.env.COPILOT_CLI_OAUTH_REFRESH_TOKEN ??
    process.env.COPILOT_CLI_OAUTH_REFRESH_TOKEN
  if (envRefreshToken) {
    const envScopes =
      process.env.COPILOT_CLI_OAUTH_SCOPES ??
      process.env.COPILOT_CLI_OAUTH_SCOPES
    if (!envScopes) {
      process.stderr.write(
        'CLAUDE_CODE_OAUTH_SCOPES is required when using CLAUDE_CODE_OAUTH_REFRESH_TOKEN.\n',
      )
      process.exit(1)
    }
    const scopes = envScopes.split(/\s+/).filter(Boolean)
    try {
      const tokens = await refreshOauthToken(envRefreshToken, { scopes })
      await installOAuthTokens(tokens)
      const orgResult = await validateForceLoginOrg()
      if (!orgResult.allowed) {
        process.stderr.write((orgResult.reason ?? 'Organization mismatch') + '\n')
        process.exit(1)
      }
      saveGlobalConfig(current =>
        current.hasCompletedOnboarding
          ? current
          : { ...current, hasCompletedOnboarding: true },
      )
      process.stdout.write('Login successful.\n')
      process.exit(0)
    } catch (err) {
      logError(err)
      process.stderr.write(`Login failed: ${errorMessage(err)}\n`)
      process.exit(1)
    }
  }

  const oauthService = new OauthService()
  try {
    const result = await oauthService.startOauthFlow(
      url => {
        process.stdout.write('Opening browser to sign in...\n')
        process.stdout.write(`If the browser didn't open, visit: ${url}\n`)
      },
      {
        loginWithClaudeAi,
        loginHint: email,
        loginMethod: sso ? 'sso' : undefined,
        orgUuid,
      },
    )
    await installOAuthTokens(result)
    const orgResult = await validateForceLoginOrg()
    if (!orgResult.allowed) {
      process.stderr.write((orgResult.reason ?? 'Organization mismatch') + '\n')
      process.exit(1)
    }
    process.stdout.write('Login successful.\n')
    process.exit(0)
  } catch (err) {
    logError(err)
    process.stderr.write(`Login failed: ${errorMessage(err)}\n`)
    process.exit(1)
  } finally {
    oauthService.cleanup()
  }
}

export async function authStatus(opts: {
  json?: boolean
  text?: boolean
  skipExit?: boolean
}): Promise<{ loggedIn: boolean; authMethod: string }> {
  const { source: authTokenSource, hasToken } = getAuthTokenSource()
  const { source: apiKeySource } = getAnthropicApiKeyWithSource()
  const hasApiKeyEnvVar =
    Boolean(process.env.ANTHROPIC_API_KEY) && !isRunningOnHomespace()
  const oauthAccount = getOauthAccountInfo()
  const subscriptionType = getSubscriptionType()
  const using3p = isUsing3pServices()
  const apiProvider = getApiProvider()
  const nonAnthropic = !isAnthropicProvider(apiProvider)
  const providerCredsOk = hasProviderCredentials(apiProvider)
  const loggedIn = nonAnthropic
    ? providerCredsOk
    : hasToken || apiKeySource !== 'none' || hasApiKeyEnvVar || using3p

  let authMethod = 'none'
  if (nonAnthropic) {
    if (isLocalProvider(apiProvider)) {
      authMethod = 'local_keyless'
    } else if (providerCredsOk) {
      authMethod = `${apiProvider}_api_key`
    }
  } else if (using3p) {
    authMethod = 'third_party'
  } else if (authTokenSource === 'claude.ai') {
    authMethod = 'claude.ai'
  } else if (authTokenSource === 'apiKeyHelper') {
    authMethod = 'api_key_helper'
  } else if (authTokenSource !== 'none') {
    authMethod = 'oauth_token'
  } else if (apiKeySource === 'ANTHROPIC_API_KEY' || hasApiKeyEnvVar) {
    authMethod = 'api_key'
  } else if (apiKeySource === '/login managed key') {
    authMethod = 'claude.ai'
  }

  const baseUrl = getProviderBaseUrl(apiProvider)
  if (opts.text) {
    process.stdout.write(
      `Logged in: ${loggedIn ? 'yes' : 'no'}\n` +
        `Auth method: ${authMethod}\n` +
        `API provider: ${apiProvider}\n` +
        (nonAnthropic ? `Base URL: ${baseUrl}\n` : '') +
        (oauthAccount?.emailAddress ? `Email: ${oauthAccount.emailAddress}\n` : '') +
        (oauthAccount?.organizationName
          ? `Organization: ${oauthAccount.organizationName}\n`
          : ''),
    )
    if (!loggedIn) {
      process.stdout.write(
        'Not logged in. Run copilot auth login to authenticate.\n',
      )
    }
  } else {
    const resolvedApiKeySource =
      apiKeySource !== 'none'
        ? apiKeySource
        : hasApiKeyEnvVar
          ? 'ANTHROPIC_API_KEY'
          : null
    const output: Record<string, string | boolean | null> = {
      loggedIn,
      authMethod,
      apiProvider,
    }
    if (resolvedApiKeySource) {
      output.apiKeySource = resolvedApiKeySource
    }
    if (authMethod === 'claude.ai') {
      output.email = oauthAccount?.emailAddress ?? null
      output.orgId = oauthAccount?.organizationUuid ?? null
      output.orgName = oauthAccount?.organizationName ?? null
      output.subscriptionType = subscriptionType ?? null
    }
    process.stdout.write(jsonStringify(output, null, 2) + '\n')
  }

  if (!opts.skipExit) {
    process.exit(loggedIn ? 0 : 1)
  }
  return { loggedIn, authMethod }
}

export async function authLogout(opts?: { skipExit?: boolean }): Promise<void> {
  try {
    await logout()
  } catch {
    process.stderr.write('Failed to log out.\n')
    if (!opts?.skipExit) process.exit(1)
    return
  }
  process.stdout.write('Successfully logged out.\n')
  if (!opts?.skipExit) process.exit(0)
}
