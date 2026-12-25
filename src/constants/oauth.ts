/**
 * Vendor-neutral OAuth 2.0 endpoint configuration.
 *
 * All hardcoded Anthropic / claude.ai / Console / staging endpoints and client
 * IDs have been removed. OAuth endpoints are inactive unless an explicit custom
 * OAuth server is configured via `COPILOT_CLI_CUSTOM_OAUTH_URL`.
 */

export const CLAUDE_AI_INFERENCE_SCOPE = 'user:inference'
export const CLAUDE_AI_PROFILE_SCOPE = 'user:profile'
const CONSOLE_SCOPE = 'org:create_api_key'

export const OAUTH_BETA_HEADER = ''

export const CONSOLE_OAUTH_SCOPES = [CONSOLE_SCOPE, CLAUDE_AI_PROFILE_SCOPE]

export const CLAUDE_AI_OAUTH_SCOPES = [
  CLAUDE_AI_PROFILE_SCOPE,
  CLAUDE_AI_INFERENCE_SCOPE,
  'user:sessions',
  'user:mcp_servers',
  'user:file_upload',
]

export const ALL_OAUTH_SCOPES = Array.from(
  new Set([...CONSOLE_OAUTH_SCOPES, ...CLAUDE_AI_OAUTH_SCOPES]),
)

export const MCP_CLIENT_METADATA_URL = ''

export interface OauthConfig {
  BASE_API_URL: string
  CONSOLE_AUTHORIZE_URL: string
  CLAUDE_AI_AUTHORIZE_URL: string
  CLAUDE_AI_ORIGIN: string
  TOKEN_URL: string
  API_KEY_URL: string
  ROLES_URL: string
  CONSOLE_SUCCESS_URL: string
  CLAUDEAI_SUCCESS_URL: string
  MANUAL_REDIRECT_URL: string
  CLIENT_ID: string
  OAUTH_FILE_SUFFIX: string
  MCP_PROXY_URL: string
  MCP_PROXY_PATH: string
}

const DISABLED_OAUTH_CONFIG: OauthConfig = Object.freeze({
  BASE_API_URL: '',
  CONSOLE_AUTHORIZE_URL: '',
  CLAUDE_AI_AUTHORIZE_URL: '',
  CLAUDE_AI_ORIGIN: '',
  TOKEN_URL: '',
  API_KEY_URL: '',
  ROLES_URL: '',
  CONSOLE_SUCCESS_URL: '',
  CLAUDEAI_SUCCESS_URL: '',
  MANUAL_REDIRECT_URL: '',
  CLIENT_ID: '',
  OAUTH_FILE_SUFFIX: '',
  MCP_PROXY_URL: '',
  MCP_PROXY_PATH: '/v1/mcp/{server_id}',
})

function buildCustomOauthConfig(rawUrl: string): OauthConfig {
  const base = rawUrl.trim().replace(/\/+$/, '')
  return {
    BASE_API_URL: base,
    CONSOLE_AUTHORIZE_URL: `${base}/oauth/authorize`,
    CLAUDE_AI_AUTHORIZE_URL: `${base}/oauth/authorize`,
    CLAUDE_AI_ORIGIN: base,
    TOKEN_URL: `${base}/v1/oauth/token`,
    API_KEY_URL: `${base}/api/oauth/create_api_key`,
    ROLES_URL: `${base}/api/oauth/roles`,
    CONSOLE_SUCCESS_URL: `${base}/oauth/code/success?app=copilot-cli`,
    CLAUDEAI_SUCCESS_URL: `${base}/oauth/code/success?app=copilot-cli`,
    MANUAL_REDIRECT_URL: `${base}/oauth/code/callback`,
    CLIENT_ID: process.env.COPILOT_CLI_OAUTH_CLIENT_ID ?? 'copilot-cli',
    OAUTH_FILE_SUFFIX: '-custom-oauth',
    MCP_PROXY_URL: base,
    MCP_PROXY_PATH: '/v1/mcp/{server_id}',
  }
}

export function fileSuffixForOauthConfig(): string {
  if (process.env.COPILOT_CLI_CUSTOM_OAUTH_URL) {
    return '-custom-oauth'
  }
  return ''
}

export function getOauthConfig(): OauthConfig {
  const customUrl = process.env.COPILOT_CLI_CUSTOM_OAUTH_URL
  if (customUrl && customUrl.trim().length > 0) {
    return buildCustomOauthConfig(customUrl)
  }
  const clientIdOverride = process.env.COPILOT_CLI_OAUTH_CLIENT_ID
  if (clientIdOverride) {
    return { ...DISABLED_OAUTH_CONFIG, CLIENT_ID: clientIdOverride }
  }
  return DISABLED_OAUTH_CONFIG
}
