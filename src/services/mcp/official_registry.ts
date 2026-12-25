/**
 * Official MCP registry URL allowlist cache (vendor-neutral).
 */

const OFFICIAL_MCP_HOST_SUFFIXES = [
  'mcp.githubcopilot.com',
  'api.githubcopilot.com',
]

const cachedOfficialUrls = new Set<string>()

export async function prefetchOfficialMcpUrls(): Promise<void> {
  // Dynamic registry entries can be registered via registerOfficialMcpUrl
}

export function registerOfficialMcpUrl(url: string): void {
  cachedOfficialUrls.add(url.replace(/\/+$/, '').toLowerCase())
}

export function isOfficialMcpUrl(url: string): boolean {
  const clean = url.replace(/\/+$/, '').toLowerCase()
  if (cachedOfficialUrls.has(clean)) {
    return true
  }
  try {
    const parsed = new URL(url)
    const host = parsed.hostname.toLowerCase()
    return OFFICIAL_MCP_HOST_SUFFIXES.some(suffix =>
      suffix.startsWith('.')
        ? host === suffix.slice(1) || host.endsWith(suffix)
        : host === suffix,
    )
  } catch {
    return false
  }
}
