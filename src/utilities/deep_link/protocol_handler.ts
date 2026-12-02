import { resolveGitHubRepoLocalPath } from '../github_repo_path_mapping.js'
import {
  DEEP_LINK_PROTOCOL,
  type DeepLinkAction,
  parseDeepLink,
} from './parse_deep_link.js'

export type ResolvedDeepLinkLaunch = {
  cwd: string
  prefillQuery?: string
  args: string[]
}

export function resolveDeepLinkLaunch(
  uri: string,
  fallbackCwd: string = process.cwd(),
): ResolvedDeepLinkLaunch {
  const action: DeepLinkAction = parseDeepLink(uri)
  const resolvedRepoPath = action.repo
    ? resolveGitHubRepoLocalPath(action.repo)
    : null
  const cwd = action.cwd ?? resolvedRepoPath ?? fallbackCwd
  const args: string[] = []
  if (action.query) {
    args.push('--prefill', action.query)
  }
  return {
    cwd,
    prefillQuery: action.query,
    args,
  }
}

export function buildOsProtocolRegistrationSpec(execPath: string): {
  platform: NodeJS.Platform
  protocol: string
  registryKeyOrDesktopEntry: string
  commandTemplate: string
} {
  if (process.platform === 'win32') {
    return {
      platform: 'win32',
      protocol: DEEP_LINK_PROTOCOL,
      registryKeyOrDesktopEntry: `HKCU\\Software\\Classes\\${DEEP_LINK_PROTOCOL}`,
      commandTemplate: `"${execPath}" --handle-uri "%1"`,
    }
  }
  if (process.platform === 'darwin') {
    return {
      platform: 'darwin',
      protocol: DEEP_LINK_PROTOCOL,
      registryKeyOrDesktopEntry: 'com.anthropic.claude-cli.url-handler',
      commandTemplate: `'${execPath.replace(/'/g, "'\\''")}' --handle-uri`,
    }
  }
  return {
    platform: process.platform,
    protocol: DEEP_LINK_PROTOCOL,
    registryKeyOrDesktopEntry: 'claude-cli-url-handler.desktop',
    commandTemplate: `${execPath} --handle-uri %u`,
  }
}
