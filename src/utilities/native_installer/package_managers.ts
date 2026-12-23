/**
 * Package manager ownership detection and upgrade command mapping
 * (`homebrew`, `winget`, `scoop`, `apt`, `npm`, `bun`, `native`).
 */

export type DetectedPackageManager =
  | 'homebrew'
  | 'winget'
  | 'scoop'
  | 'apt'
  | 'npm'
  | 'bun'
  | 'native'

export interface DetectPackageManagerOptions {
  execPath?: string
  env?: NodeJS.ProcessEnv
}

function normalizePath(p: string): string {
  return p.replace(/\\/g, '/').toLowerCase()
}

function detectFromExecPath(
  rawExecPath: string,
  env: NodeJS.ProcessEnv,
): DetectedPackageManager | null {
  const norm = normalizePath(rawExecPath)

  const brewPrefix = env.HOMEBREW_PREFIX
    ? normalizePath(env.HOMEBREW_PREFIX)
    : ''
  const brewCellar = env.HOMEBREW_CELLAR
    ? normalizePath(env.HOMEBREW_CELLAR)
    : ''
  if (
    norm.includes('/homebrew/') ||
    norm.includes('/cellar/') ||
    norm.includes('/linuxbrew/') ||
    (brewPrefix && norm.startsWith(`${brewPrefix}/`)) ||
    (brewCellar && norm.startsWith(`${brewCellar}/`))
  ) {
    return 'homebrew'
  }

  const scoopRoot = env.SCOOP ? normalizePath(env.SCOOP) : ''
  if (
    norm.includes('/scoop/apps/') ||
    norm.includes('/scoop/shims/') ||
    (scoopRoot && norm.startsWith(`${scoopRoot}/`))
  ) {
    return 'scoop'
  }

  if (
    norm.includes('/microsoft/winget/') ||
    norm.includes('/winget/packages/') ||
    norm.includes('/winget/links/') ||
    norm.includes('/windowsapps/microsoft.desktopappinstaller')
  ) {
    return 'winget'
  }

  if (
    norm.includes('/.bun/bin/') ||
    norm.includes('/.bun/install/') ||
    norm.includes('/bun/install/global/')
  ) {
    return 'bun'
  }

  if (
    norm.includes('/node_modules/') ||
    norm.includes('/appdata/roaming/npm/') ||
    norm.includes('/npm-global/') ||
    norm.includes('/lib/npm/')
  ) {
    return 'npm'
  }

  if (
    norm.includes('/.local/bin/') ||
    norm.includes('/.local/share/') ||
    norm.includes('/versions/')
  ) {
    return 'native'
  }

  if (
    (norm.startsWith('/usr/bin/') ||
      norm.startsWith('/usr/lib/') ||
      norm.startsWith('/usr/share/') ||
      norm.includes('/var/lib/dpkg/')) &&
    !norm.startsWith('/usr/local/')
  ) {
    return 'apt'
  }

  if (norm.endsWith('/bun') || norm.endsWith('/bun.exe')) {
    return 'bun'
  }

  return null
}

function detectFromEnv(env: NodeJS.ProcessEnv): DetectedPackageManager | null {
  const explicit = env.COPILOT_PACKAGE_MANAGER?.trim().toLowerCase()
  if (
    explicit === 'homebrew' ||
    explicit === 'winget' ||
    explicit === 'scoop' ||
    explicit === 'apt' ||
    explicit === 'npm' ||
    explicit === 'bun' ||
    explicit === 'native'
  ) {
    return explicit
  }

  const userAgent = (env.npm_config_user_agent ?? '').trim().toLowerCase()
  if (userAgent.startsWith('bun/')) {
    return 'bun'
  }
  if (userAgent.startsWith('npm/')) {
    return 'npm'
  }

  if (env.WINGET_PACKAGE_IDENTIFIER) {
    return 'winget'
  }
  if (env.SCOOP_HOME) {
    return 'scoop'
  }
  if (env.HOMEBREW_FORMULA) {
    return 'homebrew'
  }
  if (env.DPKG_MAINTSCRIPT_PACKAGE || env.APT_CONFIG) {
    return 'apt'
  }

  return null
}

export function detectPackageManager(
  opts?: DetectPackageManagerOptions,
): DetectedPackageManager {
  const hasExplicitExecPath = opts?.execPath !== undefined
  const hasExplicitEnv = opts?.env !== undefined
  const env: NodeJS.ProcessEnv = opts?.env ?? (hasExplicitExecPath ? {} : process.env)

  if (hasExplicitExecPath) {
    const fromPath = detectFromExecPath(opts.execPath!, env)
    if (fromPath) {
      return fromPath
    }
    const fromEnv = detectFromEnv(env)
    return fromEnv ?? 'native'
  }

  if (hasExplicitEnv) {
    const fromEnv = detectFromEnv(env)
    if (fromEnv) {
      return fromEnv
    }
    return 'native'
  }

  const fromEnv = detectFromEnv(env)
  if (fromEnv) {
    return fromEnv
  }
  return detectFromExecPath(process.execPath, env) ?? 'native'
}

export function getPackageManagerUpgradeCommand(
  pm: ReturnType<typeof detectPackageManager>,
): string | null {
  switch (pm) {
    case 'homebrew':
      return 'brew upgrade copilot'
    case 'winget':
      return 'winget upgrade copilot'
    case 'scoop':
      return 'scoop update copilot'
    case 'apt':
      return 'sudo apt update && sudo apt install --only-upgrade copilot'
    case 'npm':
      return 'npm install -g copilot-cli@latest'
    case 'bun':
      return 'bun update -g copilot-cli'
    case 'native':
      return null
  }
}
