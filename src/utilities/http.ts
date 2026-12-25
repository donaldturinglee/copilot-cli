import { getProviderApiKey, getApiProvider } from './model/providers.js'
import { getWorkload } from './workload_context.js'

export type AuthHeaders = {
  headers: Record<string, string>
  error?: string
}

export type HttpAuthProvider = {
  isClaudeAiSubscriber: () => boolean
  getOauthAccessToken: () => string | undefined
  getApiKey: () => string | undefined
  handleOauth401Error: (failedAccessToken: string | undefined) => Promise<void>
}

let authProvider: HttpAuthProvider | undefined

export function registerHttpAuthProvider(
  provider: HttpAuthProvider | undefined,
): void {
  authProvider = provider
}

function getMacroVersion(): string {
  const macroGlobal = (
    globalThis as unknown as { MACRO?: { VERSION?: string } }
  ).MACRO
  return macroGlobal?.VERSION ?? '0.0.1'
}

export function getUserAgent(): string {
  const version = getMacroVersion()
  const entrypoint = process.env.COPILOT_CLI_ENTRYPOINT ?? 'cli'
  const sdkVersion = process.env.COPILOT_AGENT_SDK_VERSION
    ? `, agent-sdk/${process.env.COPILOT_AGENT_SDK_VERSION}`
    : ''
  const clientApp = process.env.COPILOT_AGENT_SDK_CLIENT_APP
    ? `, client-app/${process.env.COPILOT_AGENT_SDK_CLIENT_APP}`
    : ''
  const workload = getWorkload()
  const workloadSuffix = workload ? `, workload/${workload}` : ''
  return `copilot-cli/${version} (${entrypoint}${sdkVersion}${clientApp}${workloadSuffix})`
}

export function getMcpUserAgent(): string {
  const base = `copilot-cli/${getMacroVersion()}`
  const parts: string[] = []
  if (process.env.COPILOT_CLI_ENTRYPOINT) {
    parts.push(process.env.COPILOT_CLI_ENTRYPOINT)
  }
  if (process.env.COPILOT_AGENT_SDK_VERSION) {
    parts.push(`agent-sdk/${process.env.COPILOT_AGENT_SDK_VERSION}`)
  }
  if (process.env.COPILOT_AGENT_SDK_CLIENT_APP) {
    parts.push(`client-app/${process.env.COPILOT_AGENT_SDK_CLIENT_APP}`)
  }
  return parts.length > 0 ? `${base} (${parts.join(', ')})` : base
}

export function getWebFetchUserAgent(): string {
  return `Copilot-User (copilot-cli/${getMacroVersion()})`
}

export function getAuthHeaders(): AuthHeaders {
  if (authProvider?.isClaudeAiSubscriber()) {
    const accessToken = authProvider.getOauthAccessToken()
    if (!accessToken) {
      return { headers: {}, error: 'No OAuth token available' }
    }
    return {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    }
  }

  const provider = getApiProvider()
  const apiKey =
    getProviderApiKey(provider) ??
    (authProvider ? authProvider.getApiKey() : undefined)
  if (!apiKey) {
    return { headers: {}, error: 'No API key available' }
  }
  if (provider === 'anthropic') {
    const authTokenEnv = process.env.ANTHROPIC_AUTH_TOKEN?.trim()
    const apiKeyEnv = process.env.ANTHROPIC_API_KEY?.trim()
    if (authTokenEnv && !apiKeyEnv && apiKey === authTokenEnv) {
      return { headers: { Authorization: `Bearer ${apiKey}` } }
    }
    return { headers: { 'x-api-key': apiKey } }
  }
  return {
    headers: {
      Authorization: `Bearer ${apiKey}`,
    },
  }
}

export async function withOauth401Retry<Result>(
  request: () => Promise<Result>,
  options?: { also403Revoked?: boolean },
): Promise<Result> {
  const failedToken = authProvider?.getOauthAccessToken()
  try {
    return await request()
  } catch (error) {
    const axiosError = error as {
      isAxiosError?: boolean
      response?: { status?: number }
    }
    const status = axiosError?.isAxiosError
      ? axiosError.response?.status
      : undefined
    const shouldRefresh =
      status === 401 || (options?.also403Revoked && status === 403)
    if (shouldRefresh && authProvider) {
      await authProvider.handleOauth401Error(failedToken)
      return request()
    }
    throw error
  }
}
