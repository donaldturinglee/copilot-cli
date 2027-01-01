import {
  Command,
  InvalidArgumentError,
  Option,
} from '@commander-js/extra-typings'
import { resolve } from 'path'
import {
  setAllowedChannels,
  setAllowedSettingSources,
  setChromeFlagOverride,
  setClientType,
  setFlagSettingsPath,
  setHasDevChannels,
  setInlinePlugins,
  setIsInteractive,
  setQuestionPreviewFormat,
  setSessionBypassPermissionsMode,
  setSessionPersistenceDisabled,
  setSessionSource,
} from './bootstrap/state.js'
import { cliError } from './cli/exit.js'
import { registerMcpXaaIdpCommand } from './commands/mcp/xaa_idp_command.js'
import { init, initializeTelemetryAfterTrust } from './entrypoints/init.js'
import { migrateAutoUpdatesToSettings } from './migrations/migrate_auto_updates_to_settings.js'
import { migrateBypassPermissionsAcceptedToSettings } from './migrations/migrate_bypass_permissions_accepted_to_settings.js'
import { migrateEnableAllProjectMcpServersToSettings } from './migrations/migrate_enable_all_project_mcp_servers_to_settings.js'
import { migrateFennecToOpus } from './migrations/migrate_fennec_to_opus.js'
import { migrateLegacyOpusToCurrent } from './migrations/migrate_legacy_opus_to_current.js'
import { migrateOpusToOpus1m } from './migrations/migrate_opus_to_opus_1m.js'
import { migrateReplBridgeEnabledToRemoteControlAtStartup } from './migrations/migrate_repl_bridge_enabled_to_remote_control_at_startup.js'
import { migrateSonnet1mToSonnet45 } from './migrations/migrate_sonnet_1m_to_sonnet_45.js'
import { migrateSonnet45ToSonnet46 } from './migrations/migrate_sonnet_45_to_sonnet_46.js'
import { resetAutoModeOptInForDefaultOffer } from './migrations/reset_auto_mode_opt_in_for_default_offer.js'
import { resetProToOpusDefault } from './migrations/reset_pro_to_opus_default.js'
import { setup } from './setup.js'
import { PERMISSION_MODES, type PermissionMode } from './types/permissions.js'
import { eagerParseCliFlag } from './utilities/cli_args.js'
import { getCwd } from './utilities/cwd.js'
import { setHasFormattedOutput } from './utilities/debug.js'
import { seedEarlyInput, stopCapturingEarlyInput } from './utilities/early_input.js'
import { isBareMode, isEnvTruthy } from './utilities/env_utils.js'
import { ensureMacroGlobals, isFeatureEnabled } from './utilities/feature_flags.js'
import { getFsImplementation } from './utilities/fs_operations.js'
import { gracefulShutdown } from './utilities/graceful_shutdown.js'
import { applyConfigEnvironmentVariables } from './utilities/managed_env.js'
import { peekForStdinData } from './utilities/process.js'
import { parseSettingSourcesFlag } from './utilities/settings/constants.js'
import { startMdmRawRead } from './utilities/settings/mdm/raw_read.js'
import { ensureMdmSettingsLoaded } from './utilities/settings/mdm/settings.js'
import { resetSettingsCache } from './utilities/settings/settings_cache.js'
import { writeFileSyncDeprecated } from './utilities/slow_operations.js'
import { profileCheckpoint, profileReport } from './utilities/startup_profiler.js'
import { generateTempFilePath } from './utilities/tempfile.js'
import { validateUuid } from './utilities/uuid.js'
import { initializeWarningHandler } from './utilities/warning_handler.js'
import { runWithWorkload } from './utilities/workload_context.js'

ensureMacroGlobals()
profileCheckpoint('main_tsx_entry')
startMdmRawRead()
profileCheckpoint('main_tsx_imports_loaded')

const SHOW_CURSOR = '\x1b[?25h'
const VALID_EFFORT_LEVELS = ['low', 'medium', 'high', 'max'] as const

export type MainRuntimeHooks = {
  onDeferredPrefetches?: () => void
  onInitSinks?: () => void
  onSetupAndSessionStartHooks?: () => Promise<void>
  onHeadlessRun?: (
    prompt: string,
    options: Record<string, unknown>,
  ) => Promise<void>
  onInteractiveRun?: (
    prompt: string,
    options: Record<string, unknown>,
  ) => Promise<void>
  subcommandHandlers?: Record<string, (...args: unknown[]) => Promise<void>>
}

let runtimeHooks: MainRuntimeHooks = {}

export function registerMainRuntimeHooks(
  hooks: Partial<MainRuntimeHooks>,
): void {
  runtimeHooks = {
    ...runtimeHooks,
    ...hooks,
    subcommandHandlers: {
      ...runtimeHooks.subcommandHandlers,
      ...hooks.subcommandHandlers,
    },
  }
}

export function startDeferredPrefetches(): void {
  if (
    isEnvTruthy(process.env.COPILOT_CLI_EXIT_AFTER_FIRST_RENDER) ||
    isBareMode()
  ) {
    return
  }
  runtimeHooks.onDeferredPrefetches?.()
}

function getMacroVersion(): string {
  const macroGlobal = (
    globalThis as unknown as { MACRO?: { VERSION?: string } }
  ).MACRO
  return macroGlobal?.VERSION ?? '0.0.1'
}

function resetCursor(): void {
  if (process.stderr.isTTY) {
    process.stderr.write(SHOW_CURSOR)
  } else if (process.stdout.isTTY) {
    process.stdout.write(SHOW_CURSOR)
  }
}

function initializeEntrypoint(isNonInteractive: boolean): void {
  if (process.env.COPILOT_CLI_ENTRYPOINT) {
    return
  }
  const args = process.argv.slice(2)
  if (args[0] === 'mcp' && args[1] === 'serve') {
    process.env.COPILOT_CLI_ENTRYPOINT = 'mcp'
    return
  }
  if (isEnvTruthy(process.env.COPILOT_CLI_ACTION)) {
    process.env.COPILOT_CLI_ENTRYPOINT = 'claude-code-github-action'
    return
  }
  process.env.COPILOT_CLI_ENTRYPOINT = isNonInteractive ? 'sdk-cli' : 'cli'
}

function determineClientType(isNonInteractive: boolean): void {
  const entrypoint = process.env.COPILOT_CLI_ENTRYPOINT
  if (isEnvTruthy(process.env.COPILOT_CLI_ACTION)) {
    setClientType('github-action')
  } else if (entrypoint === 'sdk-ts') {
    setClientType('sdk-typescript')
  } else if (entrypoint === 'sdk-py') {
    setClientType('sdk-python')
  } else if (entrypoint === 'claude-vscode') {
    setClientType('claude-vscode')
  } else if (entrypoint === 'local-agent') {
    setClientType('local-agent')
  } else if (entrypoint === 'claude-desktop') {
    setClientType('claude-desktop')
  } else if (isEnvTruthy(process.env.COPILOT_CLI_REMOTE)) {
    setClientType('remote')
  } else if (isNonInteractive || entrypoint === 'sdk-cli') {
    setClientType('sdk-cli')
  } else {
    setClientType('cli')
  }

  const previewFormat = process.env.COPILOT_CLI_QUESTION_PREVIEW_FORMAT
  if (previewFormat === 'markdown' || previewFormat === 'html') {
    setQuestionPreviewFormat(previewFormat)
  }

  if (process.env.COPILOT_CLI_ENVIRONMENT_KIND === 'bridge') {
    setSessionSource('remote-control')
  }
}

function eagerLoadSettings(argv: string[] = process.argv): void {
  profileCheckpoint('eagerLoadSettings_start')
  try {
    const settingsArg = eagerParseCliFlag('--settings', argv)
    if (settingsArg) {
      const trimmed = settingsArg.trim()
      if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
        const tempPath = generateTempFilePath('claude-flag-settings', '.json', {
          contentHash: trimmed,
        })
        writeFileSyncDeprecated(tempPath, trimmed, { encoding: 'utf-8' })
        setFlagSettingsPath(tempPath)
      } else {
        setFlagSettingsPath(resolve(getCwd(), trimmed))
      }
      resetSettingsCache()
    }

    const settingSourcesArg = eagerParseCliFlag('--setting-sources', argv)
    if (settingSourcesArg !== undefined) {
      const sources = parseSettingSourcesFlag(settingSourcesArg)
      setAllowedSettingSources(sources)
      resetSettingsCache()
    }
  } finally {
    profileCheckpoint('eagerLoadSettings_end')
  }
}

function runSyncMigrations(): void {
  migrateAutoUpdatesToSettings()
  migrateBypassPermissionsAcceptedToSettings()
  migrateEnableAllProjectMcpServersToSettings()
  migrateFennecToOpus()
  migrateLegacyOpusToCurrent()
  migrateOpusToOpus1m()
  migrateReplBridgeEnabledToRemoteControlAtStartup()
  migrateSonnet1mToSonnet45()
  migrateSonnet45ToSonnet46()
  resetAutoModeOptInForDefaultOffer()
  resetProToOpusDefault()
}

function sortKeyForOption(option: Option): string {
  return option.long?.replace(/^--/, '') ?? option.short?.replace(/^-/, '') ?? ''
}

function createSortedHelpConfig(): {
  sortSubcommands: boolean
  sortOptions: boolean
  compareOptions: (first: Option, second: Option) => number
} {
  return {
    sortSubcommands: true,
    sortOptions: true,
    compareOptions: (first: Option, second: Option) =>
      sortKeyForOption(first).localeCompare(sortKeyForOption(second)),
  }
}

function parsePositiveNumber(rawValue: string): number {
  const parsed = Number(rawValue)
  if (Number.isNaN(parsed) || parsed <= 0) {
    throw new InvalidArgumentError(`Expected a positive number, got "${rawValue}"`)
  }
  return parsed
}

function parsePositiveInteger(rawValue: string): number {
  const parsed = Number(rawValue)
  if (Number.isNaN(parsed) || parsed <= 0 || !Number.isInteger(parsed)) {
    throw new InvalidArgumentError(
      `Expected a positive integer, got "${rawValue}"`,
    )
  }
  return parsed
}

function parseEffortLevel(rawValue: string): string {
  const normalized = rawValue.toLowerCase()
  if (!(VALID_EFFORT_LEVELS as readonly string[]).includes(normalized)) {
    throw new InvalidArgumentError(
      `Invalid effort level "${rawValue}". Valid values: ${VALID_EFFORT_LEVELS.join(', ')}`,
    )
  }
  return normalized
}

async function readPipedStdin(inputFormat: string): Promise<string> {
  if (process.stdin.isTTY || inputFormat === 'stream-json') {
    return ''
  }
  const timedOut = await peekForStdinData(process.stdin, 3000)
  if (timedOut) {
    return ''
  }
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  }
  return Buffer.concat(chunks).toString('utf8').trim()
}

function registerSubcommands<
  Args extends unknown[],
  Opts extends Record<string, unknown>,
>(program: Command<Args, Opts>): void {
  const dispatchSubcommand = (name: string) => async (...args: unknown[]) => {
    const handler = runtimeHooks.subcommandHandlers?.[name]
    if (handler) {
      await handler(...args)
      return
    }
    if (name === 'agents') {
      const { agentsHandler } = await import('./cli/handlers/agents.js')
      await agentsHandler()
      return
    }
    if (name === 'auth:status') {
      const cmdOptions = (args[0] as { json?: boolean; text?: boolean } | undefined) ?? {}
      const { getAccountInformation, getAuthTokenSource, isClaudeAiSubscriber } =
        await import('./utilities/auth.js')
      const {
        getApiProvider,
        getProviderBaseUrl,
        hasProviderCredentials,
        isAnthropicProvider,
        isLocalProvider,
      } = await import('./utilities/model/providers.js')
      const apiProvider = getApiProvider()
      const nonAnthropic = !isAnthropicProvider(apiProvider)
      const info = getAccountInformation()
      const tokenSource = getAuthTokenSource()
      const loggedIn = nonAnthropic
        ? hasProviderCredentials(apiProvider)
        : tokenSource.hasToken || Boolean(info.apiKeySource)
      const authMethod = nonAnthropic
        ? isLocalProvider(apiProvider)
          ? 'local_keyless'
          : hasProviderCredentials(apiProvider)
            ? `${apiProvider}_api_key`
            : 'none'
        : isClaudeAiSubscriber()
          ? 'claude.ai'
          : info.apiKeySource ?? tokenSource.source
      const baseUrl = getProviderBaseUrl(apiProvider)
      const status = {
        loggedIn,
        authMethod,
        apiProvider,
        ...(nonAnthropic ? { baseUrl } : {}),
        ...info,
      }
      if (cmdOptions.text) {
        process.stdout.write(
          `Logged in: ${status.loggedIn ? 'yes' : 'no'}\n` +
            `Auth method: ${status.authMethod}\n` +
            `API provider: ${status.apiProvider}\n` +
            (nonAnthropic ? `Base URL: ${baseUrl}\n` : '') +
            (status.email ? `Email: ${status.email}\n` : '') +
            (status.organization ? `Organization: ${status.organization}\n` : '') +
            (status.subscription ? `Subscription: ${status.subscription}\n` : ''),
        )
      } else {
        process.stdout.write(JSON.stringify(status, null, 2) + '\n')
      }
      return
    }
    if (name === 'auth:login') {
      const cmdOptions =
        (args[0] as {
          email?: string
          sso?: boolean
          console?: boolean
          claudeai?: boolean
        } | undefined) ?? {}
      const { authLogin } = await import('./cli/handlers/auth.js')
      await authLogin(cmdOptions)
      return
    }
    if (name === 'auth:logout') {
      const { logout } = await import('./utilities/auth.js')
      await logout()
      process.stdout.write('Successfully logged out.\n')
      return
    }
    if (name === 'auto-mode:defaults') {
      const { autoModeDefaultsHandler } = await import('./cli/handlers/auto_mode.js')
      autoModeDefaultsHandler()
      return
    }
    if (name === 'auto-mode:config') {
      const { autoModeConfigHandler } = await import('./cli/handlers/auto_mode.js')
      autoModeConfigHandler()
      return
    }
    if (name === 'auto-mode:critique') {
      const opts = (args[0] as { model?: string } | undefined) ?? {}
      const { autoModeCritiqueHandler } = await import('./cli/handlers/auto_mode.js')
      await autoModeCritiqueHandler(opts)
      return
    }
    if (name === 'doctor') {
      const { doctorHandler } = await import('./cli/handlers/util.js')
      await doctorHandler()
      return
    }
    if (name === 'setup-token') {
      const { setupTokenHandler } = await import('./cli/handlers/util.js')
      await setupTokenHandler()
      return
    }
    if (name === 'install') {
      const target = typeof args[0] === 'string' ? args[0] : undefined
      const opts = (args[1] as { force?: boolean } | undefined) ?? {}
      const { updateHandler } = await import('./cli/update.js')
      await updateHandler({ target, force: opts.force })
      return
    }
    if (name === 'update') {
      const { updateHandler } = await import('./cli/update.js')
      await updateHandler()
      return
    }
    if (name === 'remote-control') {
      const opts =
        (args[0] as {
          name?: string
          verbose?: boolean
          sandbox?: boolean
          maxSessions?: number
          spawn?: 'single-session' | 'worktree' | 'same-dir'
          sessionId?: string
        } | undefined) ?? {}
      const { bridgeMain } = await import('./bridge/bridge_main.js')
      await bridgeMain({
        name: opts.name,
        verbose: opts.verbose,
        sandbox: opts.sandbox,
        maxSessions: opts.maxSessions,
        spawnMode: opts.spawn,
        sessionId: opts.sessionId,
      })
      return
    }
    if (name.startsWith('mcp:')) {
      const mcpHandlers = await import('./cli/handlers/mcp.js')
      switch (name) {
        case 'mcp:serve': {
          const opts = (args[0] as { debug?: boolean; verbose?: boolean } | undefined) ?? {}
          await mcpHandlers.mcpServeHandler(opts)
          return
        }
        case 'mcp:add': {
          const serverName = String(args[0] ?? '')
          const commandOrUrl = String(args[1] ?? '')
          const extraArgs = Array.isArray(args[2]) ? (args[2] as string[]) : []
          const opts = (args[3] as import('./commands/mcp/add_command.js').McpAddCliOptions | undefined) ?? {}
          await mcpHandlers.mcpAddHandler(serverName, commandOrUrl, extraArgs, opts)
          return
        }
        case 'mcp:remove': {
          const serverName = String(args[0] ?? '')
          const opts = (args[1] as { scope?: string } | undefined) ?? {}
          await mcpHandlers.mcpRemoveHandler(serverName, opts)
          return
        }
        case 'mcp:list':
          await mcpHandlers.mcpListHandler()
          return
        case 'mcp:get':
          await mcpHandlers.mcpGetHandler(String(args[0] ?? ''))
          return
        case 'mcp:add-json': {
          const serverName = String(args[0] ?? '')
          const json = String(args[1] ?? '')
          const opts = (args[2] as { scope?: string; clientSecret?: string } | undefined) ?? {}
          await mcpHandlers.mcpAddJsonHandler(serverName, json, opts)
          return
        }
        case 'mcp:add-from-claude-desktop': {
          const opts = (args[0] as { scope?: string } | undefined) ?? {}
          await mcpHandlers.mcpAddFromDesktopHandler(opts)
          return
        }
        case 'mcp:import-from-client': {
          const clientArg = typeof args[0] === 'string' ? args[0] : undefined
          const opts =
            (args[1] as { scope?: string; configPath?: string } | undefined) ??
            {}
          await mcpHandlers.mcpImportFromClientHandler(clientArg, opts)
          return
        }
        case 'mcp:reset-project-choices':
          await mcpHandlers.mcpResetProjectChoicesHandler()
          return
      }
    }
    if (name.startsWith('plugin:')) {
      const pluginHandlers = await import('./cli/handlers/plugins.js')
      switch (name) {
        case 'plugin:validate':
          await pluginHandlers.pluginValidateHandler(String(args[0] ?? ''))
          return
        case 'plugin:list':
          await pluginHandlers.pluginListHandler(
            (args[0] as { json?: boolean; available?: boolean } | undefined) ?? {},
          )
          return
        case 'plugin:install':
          await pluginHandlers.pluginInstallHandler(
            String(args[0] ?? ''),
            (args[1] as { scope?: string } | undefined) ?? {},
          )
          return
        case 'plugin:uninstall':
          await pluginHandlers.pluginUninstallHandler(
            String(args[0] ?? ''),
            (args[1] as { scope?: string; keepData?: boolean } | undefined) ?? {},
          )
          return
        case 'plugin:enable':
          await pluginHandlers.pluginEnableHandler(
            String(args[0] ?? ''),
            (args[1] as { scope?: string } | undefined) ?? {},
          )
          return
        case 'plugin:disable':
          await pluginHandlers.pluginDisableHandler(
            typeof args[0] === 'string' ? args[0] : undefined,
            (args[1] as { scope?: string; all?: boolean } | undefined) ?? {},
          )
          return
        case 'plugin:update':
          await pluginHandlers.pluginUpdateHandler(
            String(args[0] ?? ''),
            (args[1] as { scope?: string } | undefined) ?? {},
          )
          return
        case 'plugin:marketplace:add':
          await pluginHandlers.marketplaceAddHandler(
            String(args[0] ?? ''),
            (args[1] as { scope?: string; sparse?: string[] } | undefined) ?? {},
          )
          return
        case 'plugin:marketplace:list':
          await pluginHandlers.marketplaceListHandler(
            (args[0] as { json?: boolean } | undefined) ?? {},
          )
          return
        case 'plugin:marketplace:remove':
          await pluginHandlers.marketplaceRemoveHandler(String(args[0] ?? ''))
          return
        case 'plugin:marketplace:update':
          await pluginHandlers.marketplaceUpdateHandler(
            typeof args[0] === 'string' ? args[0] : undefined,
          )
          return
        case 'plugin:outdated':
          await pluginHandlers.pluginOutdatedHandler(
            (args[0] as { json?: boolean } | undefined) ?? {},
          )
          return
        case 'plugin:autoupdate':
          await pluginHandlers.pluginAutoupdateHandler(
            (args[0] as { dryRun?: boolean } | undefined) ?? {},
          )
          return
        case 'plugin:clean-cache':
          await pluginHandlers.pluginCleanCacheHandler(
            (args[0] as { dryRun?: boolean } | undefined) ?? {},
          )
          return
      }
    }
    if (name === 'completion') {
      const shell = String(args[0] ?? '')
      const { completionHandler } = await import('./cli/handlers/completion.js')
      await completionHandler(shell)
      return
    }
    if (name === 'up') {
      const target = typeof args[0] === 'string' ? args[0] : undefined
      const opts =
        (args[1] as { force?: boolean; check?: boolean } | undefined) ?? {}
      const { upHandler } = await import('./cli/handlers/lifecycle.js')
      await upHandler({
        target,
        force: opts.force,
        checkOnly: opts.check,
      })
      return
    }
    if (name === 'rollback') {
      const target = typeof args[0] === 'string' ? args[0] : undefined
      const { rollbackHandler } = await import('./cli/handlers/lifecycle.js')
      await rollbackHandler(target)
      return
    }
    if (name === 'log:error') {
      const opts =
        (args[0] as { limit?: number; json?: boolean } | undefined) ?? {}
      const { logErrorHandler } = await import('./cli/handlers/lifecycle.js')
      await logErrorHandler(opts)
      return
    }
    if (name === 'log:export') {
      const outputPath = typeof args[0] === 'string' ? args[0] : undefined
      const opts =
        (args[1] as { sessionId?: string } | undefined) ?? {}
      const { logExportHandler } = await import('./cli/handlers/lifecycle.js')
      await logExportHandler(outputPath, opts)
      return
    }
    if (name.startsWith('server:')) {
      const serverHandlers = await import('./cli/handlers/server.js')
      switch (name) {
        case 'server:start': {
          const opts =
            (args[0] as {
              host?: string
              port?: number
              authToken?: string
              cwd?: string
            } | undefined) ?? {}
          await serverHandlers.serverStartHandler(opts)
          return
        }
        case 'server:ssh': {
          const host = String(args[0] ?? '')
          const dir = typeof args[1] === 'string' ? args[1] : undefined
          const opts =
            (args[2] as {
              port?: number
              identityFile?: string
              remoteBin?: string
              dryRun?: boolean
            } | undefined) ?? {}
          await serverHandlers.serverSshHandler(host, dir, opts)
          return
        }
        case 'server:open': {
          const ccUrl = String(args[0] ?? '')
          const opts =
            (args[1] as { authToken?: string; prompt?: string } | undefined) ??
            {}
          await serverHandlers.serverOpenHandler(ccUrl, opts)
          return
        }
      }
    }
    if (name.startsWith('task:')) {
      const taskHandlers = await import('./cli/handlers/tasks.js')
      switch (name) {
        case 'task:create': {
          const subject = String(args[0] ?? '')
          const opts =
            (args[1] as import('./cli/handlers/tasks.js').TaskCreateCliOptions | undefined) ??
            {}
          await taskHandlers.taskCreateHandler(subject, opts)
          return
        }
        case 'task:list': {
          const opts =
            (args[0] as import('./cli/handlers/tasks.js').TaskListCliOptions | undefined) ??
            {}
          await taskHandlers.taskListHandler(opts)
          return
        }
        case 'task:get': {
          const taskId = String(args[0] ?? '')
          const opts =
            (args[1] as import('./cli/handlers/tasks.js').TaskGetCliOptions | undefined) ??
            {}
          await taskHandlers.taskGetHandler(taskId, opts)
          return
        }
        case 'task:update': {
          const taskId = String(args[0] ?? '')
          const opts =
            (args[1] as import('./cli/handlers/tasks.js').TaskUpdateCliOptions | undefined) ??
            {}
          await taskHandlers.taskUpdateHandler(taskId, opts)
          return
        }
        case 'task:delete': {
          const taskId = String(args[0] ?? '')
          const opts =
            (args[1] as import('./cli/handlers/tasks.js').TaskDeleteCliOptions | undefined) ??
            {}
          await taskHandlers.taskDeleteHandler(taskId, opts)
          return
        }
        case 'task:dir': {
          const opts =
            (args[0] as import('./cli/handlers/tasks.js').TaskDirCliOptions | undefined) ??
            {}
          await taskHandlers.taskDirHandler(opts)
          return
        }
      }
    }
    cliError(`Subcommand "${name}" is not implemented in this phase.`)
  }

  program
    .command('agents')
    .description('List configured agents')
    .option('--setting-sources <sources>', 'Setting sources to load')
    .action(dispatchSubcommand('agents'))

  const authCommand = program
    .command('auth')
    .description('Manage authentication')
  authCommand
    .command('login')
    .description('Sign in to your account')
    .option('--email <email>', 'Pre-fill email address')
    .option('--sso', 'Sign in with SSO')
    .option('--console', 'Authenticate with Anthropic Console')
    .option('--claudeai', 'Authenticate with Claude.ai')
    .action(dispatchSubcommand('auth:login'))
  authCommand
    .command('logout')
    .description('Sign out of your account')
    .action(dispatchSubcommand('auth:logout'))
  authCommand
    .command('status')
    .description('Show authentication status')
    .option('--json', 'Output JSON')
    .option('--text', 'Output human-readable text')
    .action(dispatchSubcommand('auth:status'))

  program
    .command('doctor')
    .description('Check the health of your installation')
    .action(dispatchSubcommand('doctor'))

  program
    .command('install [target]')
    .description('Install native build')
    .option('--force', 'Force reinstall')
    .action(dispatchSubcommand('install'))

  const mcpCommand = program
    .command('mcp')
    .description('Configure and manage MCP servers')
  mcpCommand
    .command('serve')
    .description('Start an MCP server')
    .option('-d, --debug', 'Enable debug mode')
    .option('--verbose', 'Enable verbose logging')
    .action(dispatchSubcommand('mcp:serve'))
  mcpCommand
    .command('add <name> <commandOrUrl> [args...]')
    .description('Add an MCP server')
    .option('-s, --scope <scope>', 'Configuration scope (local, user, project)')
    .option('-t, --transport <transport>', 'Transport type (stdio, sse, http)')
    .option('-e, --env <env...>', 'Set environment variables (KEY=val)')
    .option('-H, --header <header...>', 'Set HTTP headers (Key: Value)')
    .option('--client-id <clientId>', 'OAuth client ID')
    .option('--client-secret <secret>', 'OAuth client secret')
    .option('--callback-port <port>', 'Fixed OAuth callback port', parsePositiveInteger)
    .option('--xaa', 'Enable SEP-990 Enterprise Auth (XAA)')
    .action(dispatchSubcommand('mcp:add'))
  mcpCommand
    .command('remove <name>')
    .description('Remove an MCP server')
    .option('-s, --scope <scope>', 'Configuration scope')
    .action(dispatchSubcommand('mcp:remove'))
  mcpCommand
    .command('list')
    .description('List configured MCP servers')
    .action(dispatchSubcommand('mcp:list'))
  mcpCommand
    .command('get <name>')
    .description('Get details for an MCP server')
    .action(dispatchSubcommand('mcp:get'))
  mcpCommand
    .command('add-json <name> <json>')
    .description('Add an MCP server from a JSON string')
    .option('-s, --scope <scope>', 'Configuration scope')
    .option('--client-secret <secret>', 'OAuth client secret')
    .action(dispatchSubcommand('mcp:add-json'))
  mcpCommand
    .command('add-from-claude-desktop')
    .description('Import MCP servers from Claude Desktop')
    .option('-s, --scope <scope>', 'Configuration scope')
    .action(dispatchSubcommand('mcp:add-from-claude-desktop'))
  mcpCommand
    .command('import-from-client [client]')
    .description(
      'Import MCP servers from Cursor, VS Code, Windsurf, or Claude Desktop',
    )
    .option('-s, --scope <scope>', 'Configuration scope')
    .option('--config-path <path>', 'Explicit config file path')
    .action(dispatchSubcommand('mcp:import-from-client'))
  mcpCommand
    .command('reset-project-choices')
    .description('Reset approved and rejected project-scoped MCP servers')
    .action(dispatchSubcommand('mcp:reset-project-choices'))
  registerMcpXaaIdpCommand(mcpCommand)

  const pluginCommand = program
    .command('plugin')
    .alias('plugins')
    .description('Manage plugins')
  pluginCommand
    .command('validate <path>')
    .description('Validate a plugin manifest')
    .action(dispatchSubcommand('plugin:validate'))
  pluginCommand
    .command('list')
    .description('List installed plugins')
    .option('--json', 'Output JSON')
    .option('--available', 'Include available plugins')
    .action(dispatchSubcommand('plugin:list'))
  pluginCommand
    .command('install <plugin>')
    .alias('i')
    .description('Install a plugin')
    .option('-s, --scope <scope>', 'Installation scope (user, project, local)')
    .action(dispatchSubcommand('plugin:install'))
  pluginCommand
    .command('uninstall <plugin>')
    .alias('remove')
    .alias('rm')
    .description('Uninstall a plugin')
    .option('-s, --scope <scope>', 'Scope to uninstall from')
    .option('--keep-data', 'Preserve persistent plugin data directory')
    .action(dispatchSubcommand('plugin:uninstall'))
  pluginCommand
    .command('enable <plugin>')
    .description('Enable a plugin')
    .option('-s, --scope <scope>', 'Configuration scope')
    .action(dispatchSubcommand('plugin:enable'))
  pluginCommand
    .command('disable [plugin]')
    .description('Disable a plugin')
    .option('-s, --scope <scope>', 'Configuration scope')
    .option('-a, --all', 'Disable all enabled plugins')
    .action(dispatchSubcommand('plugin:disable'))
  pluginCommand
    .command('update <plugin>')
    .description('Update a plugin')
    .option('-s, --scope <scope>', 'Configuration scope')
    .action(dispatchSubcommand('plugin:update'))
  pluginCommand
    .command('outdated')
    .description('List installed plugins with available updates')
    .option('--json', 'Output JSON')
    .action(dispatchSubcommand('plugin:outdated'))
  pluginCommand
    .command('autoupdate')
    .description('Automatically update all outdated plugins')
    .option('--dry-run', 'Preview available updates without installing')
    .action(dispatchSubcommand('plugin:autoupdate'))
  pluginCommand
    .command('clean-cache')
    .description('Remove orphaned plugin cache directories')
    .option('--dry-run', 'Preview directories without deleting')
    .action(dispatchSubcommand('plugin:clean-cache'))

  const marketplaceCommand = pluginCommand
    .command('marketplace')
    .description('Manage plugin marketplaces')
  marketplaceCommand
    .command('add <source>')
    .description('Add a plugin marketplace')
    .option('-s, --scope <scope>', 'Configuration scope')
    .option('--sparse <paths...>', 'Git sparse-checkout paths')
    .action(dispatchSubcommand('plugin:marketplace:add'))
  marketplaceCommand
    .command('list')
    .description('List plugin marketplaces')
    .option('--json', 'Output JSON')
    .action(dispatchSubcommand('plugin:marketplace:list'))
  marketplaceCommand
    .command('remove <name>')
    .alias('rm')
    .description('Remove a plugin marketplace')
    .action(dispatchSubcommand('plugin:marketplace:remove'))
  marketplaceCommand
    .command('update [name]')
    .description('Update plugin marketplaces')
    .action(dispatchSubcommand('plugin:marketplace:update'))

  program
    .command('setup-token')
    .description('Set up a long-lived authentication token')
    .action(dispatchSubcommand('setup-token'))

  const autoModeCommand = program
    .command('auto-mode')
    .description('Inspect and critique auto permission mode rules')
  autoModeCommand
    .command('defaults')
    .description('Print default auto mode rules')
    .action(dispatchSubcommand('auto-mode:defaults'))
  autoModeCommand
    .command('config')
    .description('Print effective auto mode rules')
    .action(dispatchSubcommand('auto-mode:config'))
  autoModeCommand
    .command('critique')
    .description('Critique custom auto mode rules')
    .option('--model <model>', 'Model to run rule critique')
    .action(dispatchSubcommand('auto-mode:critique'))

  program
    .command('remote-control')
    .alias('bridge')
    .description('Start a Remote Control Bridge session')
    .option('-n, --name <name>', 'Initial session name')
    .option('--verbose', 'Enable verbose bridge output')
    .option('--sandbox', 'Enable sandboxed child sessions')
    .option('--max-sessions <count>', 'Maximum concurrent sessions', parsePositiveInteger)
    .option('--spawn <mode>', 'Spawn mode (single-session, worktree, same-dir)')
    .option('--session-id <id>', 'Reconnect to an existing bridge session ID')
    .action(dispatchSubcommand('remote-control'))

  program
    .command('update')
    .alias('upgrade')
    .description('Check for updates and install if available')
    .action(dispatchSubcommand('update'))

  program
    .command('up [target]')
    .description('Upgrade Copilot CLI to the latest or specified version')
    .option('--force', 'Force reinstall')
    .option('--check', 'Check update status without installing')
    .action(dispatchSubcommand('up'))

  program
    .command('rollback [target]')
    .description('Roll back Copilot CLI to the previous or specified installed version')
    .action(dispatchSubcommand('rollback'))

  const logCommand = program
    .command('log')
    .description('Inspect and export diagnostic and error logs')
  logCommand
    .command('error')
    .description('Display recent CLI error logs')
    .option('-n, --limit <count>', 'Maximum error entries to display', parsePositiveInteger)
    .option('--json', 'Output JSON')
    .action(dispatchSubcommand('log:error'))
  logCommand
    .command('export [outputPath]')
    .description('Export diagnostic and session log bundle')
    .option('--session-id <id>', 'Specific session ID to include')
    .action(dispatchSubcommand('log:export'))

  const serverCommand = program
    .command('server')
    .description('Start or connect to a DirectConnect HTTP/WebSocket session server')
    .option('--host <host>', 'Host interface to bind')
    .option('-p, --port <port>', 'Port to listen on', parsePositiveInteger)
    .option('--auth-token <token>', 'Bearer token required for incoming sessions')
    .option('--cwd <dir>', 'Working directory for hosted sessions')
    .action(dispatchSubcommand('server:start'))
  serverCommand
    .command('ssh <host> [dir]')
    .description('Launch a remote Copilot CLI server session over SSH')
    .option('-p, --port <port>', 'SSH port', parsePositiveInteger)
    .option('-i, --identity-file <path>', 'SSH private key path')
    .option('--remote-bin <bin>', 'Remote binary path')
    .option('--dry-run', 'Print SSH command without executing')
    .action(dispatchSubcommand('server:ssh'))
  serverCommand
    .command('open <ccUrl>')
    .description('Connect to a DirectConnect cc:// or http(s):// session URL')
    .option('--auth-token <token>', 'Bearer authentication token')
    .option('--prompt <text>', 'Initial prompt to send upon connecting')
    .action(dispatchSubcommand('server:open'))

  program
    .command('ssh <host> [dir]')
    .description('Connect to a remote workspace over SSH')
    .option('-p, --port <port>', 'SSH port', parsePositiveInteger)
    .option('-i, --identity-file <path>', 'SSH private key path')
    .option('--remote-bin <bin>', 'Remote binary path')
    .option('--dry-run', 'Print SSH command without executing')
    .action(dispatchSubcommand('server:ssh'))

  program
    .command('open <ccUrl>')
    .description('Open a DirectConnect cc:// or http(s):// session URL')
    .option('--auth-token <token>', 'Bearer authentication token')
    .option('--prompt <text>', 'Initial prompt to send upon connecting')
    .action(dispatchSubcommand('server:open'))

  const taskCommand = program
    .command('task')
    .description('Manage shared session and team tasks from the command line')
  taskCommand
    .command('create <subject>')
    .description('Create a new task item')
    .option('-d, --description <text>', 'Task description')
    .option('--owner <owner>', 'Assigned agent or user owner')
    .option('--status <status>', 'Initial task status (pending, in_progress, completed)')
    .option('--blocks <ids...>', 'Task IDs blocked by this task')
    .option('--blocked-by <ids...>', 'Task IDs blocking this task')
    .option('--list-id <id>', 'Explicit task list ID')
    .option('--json', 'Output JSON')
    .action(dispatchSubcommand('task:create'))
  taskCommand
    .command('list')
    .description('List tasks in the active or specified task list')
    .option('--status <status>', 'Filter by status')
    .option('--owner <owner>', 'Filter by owner')
    .option('--list-id <id>', 'Explicit task list ID')
    .option('--json', 'Output JSON')
    .action(dispatchSubcommand('task:list'))
  taskCommand
    .command('get <id>')
    .description('Inspect a task item by ID')
    .option('--list-id <id>', 'Explicit task list ID')
    .option('--json', 'Output JSON')
    .action(dispatchSubcommand('task:get'))
  taskCommand
    .command('update <id>')
    .description('Update an existing task item')
    .option('--subject <subject>', 'New task subject')
    .option('-d, --description <text>', 'New task description')
    .option('--status <status>', 'New status (pending, in_progress, completed)')
    .option('--owner <owner>', 'Assign owner')
    .option('--clear-owner', 'Clear current owner')
    .option('--add-blocks <ids...>', 'Add blocked task IDs')
    .option('--add-blocked-by <ids...>', 'Add blocking task IDs')
    .option('--remove-blocks <ids...>', 'Remove blocked task IDs')
    .option('--remove-blocked-by <ids...>', 'Remove blocking task IDs')
    .option('--list-id <id>', 'Explicit task list ID')
    .option('--json', 'Output JSON')
    .action(dispatchSubcommand('task:update'))
  taskCommand
    .command('delete <id>')
    .description('Delete a task item by ID')
    .option('--list-id <id>', 'Explicit task list ID')
    .option('--json', 'Output JSON')
    .action(dispatchSubcommand('task:delete'))
  taskCommand
    .command('dir')
    .description('Print the filesystem directory for the task list')
    .option('--list-id <id>', 'Explicit task list ID')
    .action(dispatchSubcommand('task:dir'))

  program
    .command('completion <shell>')
    .description('Generate shell autocompletion script (bash, zsh, fish, powershell)')
    .action(dispatchSubcommand('completion'))
}

export function createCliProgram(argv: string[] = process.argv) {
  const versionStr = `${getMacroVersion()} (Copilot CLI)`
  const program = new Command()
    .configureHelp(createSortedHelpConfig())
    .enablePositionalOptions()
    .name('claude')
    .description(
      'Copilot CLI - starts an interactive session by default, use -p/--print for non-interactive output',
    )
    .argument('[prompt]', 'Your prompt', String)
    .helpOption('-h, --help', 'Display help for command')
    .version(versionStr, '-v, --version', 'Output the version number')
    .option('-d, --debug [filter]', 'Enable debug mode with optional category filter', () => true)
    .addOption(
      new Option('--d2e, --debug-to-stderr', 'Write debug logs to stderr').hideHelp(),
    )
    .option('--debug-file <path>', 'Write debug logs to a specific file path', () => true)
    .option('--verbose', 'Override verbose mode setting from config', () => true)
    .option('-p, --print', 'Print response and exit (useful for pipes)', () => true)
    .option('--bare', 'Minimal mode skipping hooks, plugins, and non-essential startup', () => true)
    .addOption(new Option('--init', 'Run setup hooks for init').hideHelp())
    .addOption(
      new Option('--init-only', 'Run setup and session start hooks then exit').hideHelp(),
    )
    .addOption(
      new Option('--maintenance', 'Run setup hooks for maintenance').hideHelp(),
    )
    .addOption(
      new Option('--output-format <format>', 'Output format (only works with --print)').choices([
        'text',
        'json',
        'stream-json',
      ]),
    )
    .addOption(
      new Option('--input-format <format>', 'Input format (only works with --print)').choices([
        'text',
        'stream-json',
      ]),
    )
    .option('--json-schema <schema>', 'JSON schema for structured output validation', String)
    .option('--include-hook-events', 'Include hook events in stream-json output', () => true)
    .option(
      '--include-partial-messages',
      'Include partial message chunks as they arrive (only with --print and --output-format=stream-json)',
      () => true,
    )
    .option('--mcp-debug', '[DEPRECATED] Enable MCP debug mode', () => true)
    .option(
      '--dangerously-skip-permissions',
      'Bypass all permission checks (recommended only for sandboxes with no internet access)',
      () => true,
    )
    .option(
      '--allow-dangerously-skip-permissions',
      'Enable bypassing all permission checks as an option without enabling by default',
      () => true,
    )
    .addOption(
      new Option('--permission-mode <mode>', 'Permission mode to use for the session').choices(
        [...PERMISSION_MODES],
      ),
    )
    .addOption(
      new Option('--thinking <mode>', 'Thinking mode').choices([
        'enabled',
        'adaptive',
        'disabled',
      ]).hideHelp(),
    )
    .addOption(
      new Option('--max-thinking-tokens <tokens>', 'Max thinking tokens')
        .argParser(Number)
        .hideHelp(),
    )
    .addOption(
      new Option('--max-turns <turns>', 'Maximum agentic turns')
        .argParser(parsePositiveInteger)
        .hideHelp(),
    )
    .option(
      '--max-budget-usd <amount>',
      'Maximum dollar amount to spend on API calls (only works with --print)',
      parsePositiveNumber,
    )
    .addOption(
      new Option('--task-budget <tokens>', 'API task token budget')
        .argParser(parsePositiveInteger)
        .hideHelp(),
    )
    .option(
      '--replay-user-messages',
      'Re-emit user messages from stdin back on stdout',
      () => true,
    )
    .addOption(
      new Option('--enable-auth-status', 'Emit SDK auth status messages')
        .default(false)
        .hideHelp(),
    )
    .option('--allowedTools, --allowed-tools <tools...>', 'Comma or space-separated list of tool names to allow')
    .option('--tools <tools...>', 'Specify the list of available built-in tools')
    .option('--disallowedTools, --disallowed-tools <tools...>', 'Comma or space-separated list of tool names to deny')
    .option('--mcp-config <configs...>', 'Load MCP servers from JSON files or strings')
    .option('--strict-mcp-config', 'Only use MCP servers from --mcp-config', () => true)
    .addOption(
      new Option('--channels <entries...>', 'Approved MCP notification channels').hideHelp(),
    )
    .addOption(
      new Option(
        '--dangerously-load-development-channels <entries...>',
        'Load unverified development MCP channels',
      ).hideHelp(),
    )
    .addOption(
      new Option('--permission-prompt-tool <tool>', 'MCP tool to use for permission prompts').hideHelp(),
    )
    .option('--system-prompt <prompt>', 'System prompt to use for the session', String)
    .addOption(
      new Option('--system-prompt-file <file>', 'File containing system prompt').hideHelp(),
    )
    .option('--append-system-prompt <prompt>', 'Append a system prompt to the default system prompt', String)
    .addOption(
      new Option('--append-system-prompt-file <file>', 'File containing system prompt to append').hideHelp(),
    )
    .option('-c, --continue', 'Continue the most recent conversation in the current directory', () => true)
    .option('-r, --resume [value]', 'Resume a conversation by session ID, or open an interactive picker', (val: string) => val || true)
    .option('--fork-session', 'When resuming, create a new session ID instead of reusing the original', () => true)
    .option('--from-pr [value]', 'Resume a session linked to a PR by PR number/URL', (val: string) => val || true)
    .option('--no-session-persistence', 'Disable session persistence (only works with --print)')
    .addOption(new Option('--resume-session-at <messageId>', 'Resume up to a specific message ID').hideHelp())
    .addOption(new Option('--rewind-files <userMessageId>', 'Rewind files to a specific user message').hideHelp())
    .addOption(new Option('--prefill <text>', 'Seed early input buffer').hideHelp())
    .option('--provider <provider>', 'LLM provider (anthropic, openai, gemini, openrouter, ollama, lmstudio, vllm, local, bedrock, vertex, foundry)', String)
    .option('--api-base-url <url>', 'Override the base URL for the active LLM provider', String)
    .option('--model <model>', 'Model for the current session (supports provider:model syntax)', String)
    .option('--effort <level>', 'Effort level for the current session (low, medium, high, max)', parseEffortLevel)
    .option('--agent <agent>', 'Agent for the current session', String)
    .option('--agents <json>', 'JSON object defining custom agents', String)
    .option('--betas <betas...>', 'Beta headers to include in API requests')
    .option('--fallback-model <model>', 'Enable automatic fallback to specified model when default is overloaded', String)
    .addOption(new Option('--workload <tag>', 'Billing-header workload tag').hideHelp())
    .option('--settings <fileOrJson>', 'Path to a settings JSON file or a JSON string to load additional settings from', String)
    .option('--setting-sources <sources>', 'Comma-separated list of setting sources to load (user, project, local)', String)
    .option('--add-dir <directories...>', 'Additional directories to allow tool access to')
    .option('--ide', 'Automatically connect to IDE on startup', () => true)
    .option('--session-id <uuid>', 'Use a specific session ID for the conversation (must be a valid UUID)', String)
    .option('-n, --name <name>', 'Set a display name for this session', String)
    .option(
      '--plugin-dir <path>',
      'Load plugins from directories for this session only (repeatable)',
      (val: string, prev: string[]) => [...prev, val],
      [] as string[],
    )
    .option('--disable-slash-commands', 'Disable all skills', () => true)
    .option('--chrome', 'Enable Claude in Chrome integration')
    .option('--no-chrome', 'Disable Claude in Chrome integration')
    .option('--file <specs...>', 'File resources to download at startup (file_id:relative_path)')
    .option('-w, --worktree [name]', 'Create a new git worktree for this session')
    .option('--tmux', 'Create a tmux session for the worktree (requires --worktree)')
    .option('--advisor <model>', 'Configure an advisor model for architectural guidance', String)
    .addOption(new Option('--proactive', 'Enable proactive background agent polling').hideHelp())
    .addOption(new Option('--afk', 'Run unattended background execution mode').hideHelp())
    .addOption(
      new Option('--idle-timeout <seconds>', 'Idle timeout in seconds for unattended sessions')
        .argParser(parsePositiveInteger)
        .hideHelp(),
    )
    .addOption(new Option('--teammate-mode', 'Run as a subordinate swarm teammate worker').hideHelp())
    .addOption(new Option('--team-name <name>', 'Swarm team name').hideHelp())
    .addOption(new Option('--agent-id <id>', 'Agent or worker identifier').hideHelp())
    .addOption(new Option('--agent-name <name>', 'Agent or worker display name').hideHelp())
    .addOption(new Option('--agent-color <color>', 'Teammate badge color').hideHelp())
    .addOption(new Option('--parent-session-id <uuid>', 'Parent session ID for spawned worker').hideHelp())
    .addOption(new Option('--messaging-socket-path <path>', 'IPC socket path for swarm messaging').hideHelp())
    .addOption(new Option('--delegate-permissions', 'Delegate interactive tool permissions to coordinator').hideHelp())
    .addOption(new Option('--plan-mode-required', 'Require plan approval before mutating tools').hideHelp())
    .addOption(new Option('--handle-uri <uri>', 'Handle a deep-link protocol URI').hideHelp())
    .addOption(new Option('--sdk-url <url>', 'SDK remote WebSocket URL').hideHelp())
    .addOption(new Option('--teleport [session]', 'Resume a teleport session').hideHelp())
    .addOption(new Option('--remote [description]', 'Create a remote session').hideHelp())

  if (isFeatureEnabled('TRANSCRIPT_CLASSIFIER')) {
    program.addOption(
      new Option('--enable-auto-mode', 'Enable auto permission mode').hideHelp(),
    )
  }
  if (isFeatureEnabled('HARD_FAIL')) {
    program.addOption(
      new Option('--hard-fail', 'Exit immediately on logged errors').hideHelp(),
    )
  }

  const hasPrintFlag = argv.includes('-p') || argv.includes('--print')
  if (!hasPrintFlag) {
    registerSubcommands(program)
  }

  program.hook('preAction', async (_thisCommand, actionCommand) => {
    profileCheckpoint('preAction_start')
    await ensureMdmSettingsLoaded()
    profileCheckpoint('preAction_after_mdm')

    await init()
    profileCheckpoint('preAction_after_init')

    if (!isEnvTruthy(process.env.COPILOT_CLI_DISABLE_TERMINAL_TITLE)) {
      process.title = 'copilot'
    }

    runtimeHooks.onInitSinks?.()

    const pluginDirs = actionCommand.getOptionValue('pluginDir') as
      | string[]
      | undefined
    if (pluginDirs && pluginDirs.length > 0) {
      setInlinePlugins(pluginDirs)
    }

    const rootProvider =
      (actionCommand.getOptionValue('provider') as string | undefined) ??
      (_thisCommand.getOptionValue('provider') as string | undefined)
    const rootApiBaseUrl =
      (actionCommand.getOptionValue('apiBaseUrl') as string | undefined) ??
      (_thisCommand.getOptionValue('apiBaseUrl') as string | undefined)
    if (rootProvider || rootApiBaseUrl) {
      const { normalizeProviderId, setApiBaseUrlOverride, setProviderOverride } =
        await import('./utilities/model/providers.js')
      if (rootProvider) {
        const normalized = normalizeProviderId(rootProvider)
        if (!normalized) {
          cliError(
            `Error: Unknown --provider "${rootProvider}". Supported providers: anthropic, openai, gemini, openrouter, ollama, lmstudio, vllm, local, bedrock, vertex, foundry.`,
          )
        }
        setProviderOverride(normalized)
        process.env.COPILOT_CLI_PROVIDER = normalized
      }
      if (rootApiBaseUrl) {
        setApiBaseUrlOverride(rootApiBaseUrl)
        process.env.COPILOT_CLI_API_BASE_URL = rootApiBaseUrl
      }
    }

    runSyncMigrations()
  })

  program.action(async (rawPrompt, rawOptions) => {
    const options = rawOptions as Record<string, unknown>

    if (options.bare) {
      process.env.COPILOT_CLI_SIMPLE = '1'
    }

    let prompt = typeof rawPrompt === 'string' ? rawPrompt : ''
    if (prompt === 'code') {
      process.stderr.write(
        'Warning: ignoring literal "code" positional argument.\n',
      )
      prompt = ''
    }

    if (typeof options.prefill === 'string') {
      seedEarlyInput(options.prefill)
    }

    if (typeof options.chrome === 'boolean') {
      setChromeFlagOverride(options.chrome)
    }

    if (typeof options.advisor === 'string' && options.advisor.trim()) {
      process.env.COPILOT_CLI_ADVISOR_MODEL = options.advisor.trim()
    }
    if (typeof options.teamName === 'string' && options.teamName.trim()) {
      process.env.COPILOT_CLI_TEAM_NAME = options.teamName.trim()
    }
    if (typeof options.agentName === 'string' && options.agentName.trim()) {
      process.env.COPILOT_CLI_AGENT_NAME = options.agentName.trim()
    }
    if (typeof options.agentId === 'string' && options.agentId.trim()) {
      process.env.COPILOT_CLI_AGENT_ID = options.agentId.trim()
    }
    if (options.delegatePermissions) {
      process.env.COPILOT_CLI_DELEGATE_PERMISSIONS = '1'
    }
    if (typeof options.handleUri === 'string' && options.handleUri.trim()) {
      const { parseDeepLink } = await import('./utilities/deep_link/index.js')
      const parsedLink = parseDeepLink(options.handleUri.trim())
      if (parsedLink.query && !prompt) {
        prompt = parsedLink.query
      }
    }

    const workloadTag =
      typeof options.workload === 'string' ? options.workload : undefined
    const executeAction = async (): Promise<void> => {
      if (options.tmux) {
      if (!options.worktree) {
        cliError('Error: --tmux requires --worktree.')
      }
      if (process.platform === 'win32') {
        cliError('Error: --tmux is not supported on Windows.')
      }
    }

    const sdkUrl = typeof options.sdkUrl === 'string' ? options.sdkUrl : undefined
    let inputFormat =
      typeof options.inputFormat === 'string' ? options.inputFormat : undefined
    let outputFormat =
      typeof options.outputFormat === 'string'
        ? options.outputFormat
        : undefined
    let isPrint = Boolean(options.print)

    if (sdkUrl) {
      inputFormat = 'stream-json'
      outputFormat = 'stream-json'
      isPrint = true
    }

    if (
      options.sessionId &&
      (options.continue || options.resume) &&
      !options.forkSession
    ) {
      cliError(
        'Error: --session-id cannot be used with --continue or --resume unless --fork-session is also specified.',
      )
    }

    let validatedSessionId: string | undefined
    if (typeof options.sessionId === 'string') {
      if (sdkUrl) {
        validatedSessionId = options.sessionId
      } else {
        const parsedUuid = validateUuid(options.sessionId)
        if (!parsedUuid) {
          cliError('Error: Invalid session ID. Must be a valid UUID.')
        }
        validatedSessionId = parsedUuid
      }
    }

    if (
      options.fallbackModel &&
      options.model &&
      options.fallbackModel === options.model
    ) {
      cliError(
        'Error: --fallback-model cannot be the same as --model.',
      )
    }

    if (options.systemPrompt && options.systemPromptFile) {
      cliError(
        'Error: --system-prompt and --system-prompt-file are mutually exclusive.',
      )
    }
    if (typeof options.systemPromptFile === 'string') {
      try {
        options.systemPrompt = getFsImplementation().readFileSync(
          options.systemPromptFile,
          { encoding: 'utf-8' },
        )
      } catch (error) {
        cliError(
          `Error: Failed to read --system-prompt-file: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }

    if (options.appendSystemPrompt && options.appendSystemPromptFile) {
      cliError(
        'Error: --append-system-prompt and --append-system-prompt-file are mutually exclusive.',
      )
    }
    if (typeof options.appendSystemPromptFile === 'string') {
      try {
        options.appendSystemPrompt = getFsImplementation().readFileSync(
          options.appendSystemPromptFile,
          { encoding: 'utf-8' },
        )
      } catch (error) {
        cliError(
          `Error: Failed to read --append-system-prompt-file: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }

    if (inputFormat === 'stream-json' && outputFormat !== 'stream-json') {
      cliError(
        'Error: --input-format=stream-json requires --output-format=stream-json.',
      )
    }

    if (
      options.replayUserMessages &&
      (inputFormat !== 'stream-json' || outputFormat !== 'stream-json')
    ) {
      cliError(
        'Error: --replay-user-messages requires both --input-format=stream-json and --output-format=stream-json.',
      )
    }

    const isInitOnly = Boolean(options.initOnly)
    const isNonInteractive =
      isPrint || isInitOnly || Boolean(sdkUrl) || !process.stdout.isTTY

    if (
      options.includePartialMessages &&
      (!isNonInteractive || outputFormat !== 'stream-json')
    ) {
      cliError(
        'Error: --include-partial-messages requires --print and --output-format=stream-json.',
      )
    }

    if (options.sessionPersistence === false && !isNonInteractive) {
      cliError(
        'Error: --no-session-persistence can only be used with --print.',
      )
    }

    const permissionMode: PermissionMode = options.dangerouslySkipPermissions
      ? 'bypassPermissions'
      : ((options.permissionMode as PermissionMode | undefined) ?? 'default')

    setSessionBypassPermissionsMode(permissionMode === 'bypassPermissions')

    const worktreeOption = options.worktree
    const worktreeEnabled = Boolean(worktreeOption)
    const worktreeName =
      typeof worktreeOption === 'string' ? worktreeOption : undefined

    await setup(
      getCwd(),
      permissionMode,
      Boolean(options.allowDangerouslySkipPermissions),
      worktreeEnabled,
      worktreeName,
      Boolean(options.tmux),
      validatedSessionId,
    )

    if (isInitOnly) {
      applyConfigEnvironmentVariables()
      await runtimeHooks.onSetupAndSessionStartHooks?.()
      await gracefulShutdown(0)
      return
    }

    if (!options.bare && !isBareMode()) {
      const [{ initBundledSkills }, { initBuiltinPlugins }, { cleanupOrphanedPluginVersionsInBackground }, { initializeLspServerManager }, { parseChannelEntry }] =
        await Promise.all([
          import('./skills/bundled/index.js'),
          import('./plugins/bundled/index.js'),
          import('./utilities/plugins/cache_utils.js'),
          import('./services/lsp/manager.js'),
          import('./services/mcp/channel_allowlist.js'),
        ])
      initBundledSkills()
      initBuiltinPlugins()
      cleanupOrphanedPluginVersionsInBackground()
      initializeLspServerManager()

      const channelEntries = Array.isArray(options.channels)
        ? (options.channels as string[])
            .map(raw => parseChannelEntry(raw, false))
            .filter((e): e is NonNullable<typeof e> => e !== null)
        : []
      const devChannelEntries = Array.isArray(
        options.dangerouslyLoadDevelopmentChannels,
      )
        ? (options.dangerouslyLoadDevelopmentChannels as string[])
            .map(raw => parseChannelEntry(raw, true))
            .filter((e): e is NonNullable<typeof e> => e !== null)
        : []
      if (channelEntries.length > 0 || devChannelEntries.length > 0) {
        setAllowedChannels([...channelEntries, ...devChannelEntries])
        if (devChannelEntries.length > 0) {
          setHasDevChannels(true)
        }
      }
    }

    if (!prompt && !process.stdin.isTTY && isNonInteractive) {
      prompt = await readPipedStdin(inputFormat ?? 'text')
    }

    if (isNonInteractive) {
      if (outputFormat === 'json' || outputFormat === 'stream-json') {
        setHasFormattedOutput(true)
      }
      applyConfigEnvironmentVariables()
      initializeTelemetryAfterTrust()
      if (options.sessionPersistence === false) {
        setSessionPersistenceDisabled(true)
      }
      if (runtimeHooks.onHeadlessRun) {
        await runtimeHooks.onHeadlessRun(prompt, options)
        return
      }
      const { runHeadless } = await import('./cli/print.js')
      await runHeadless(prompt, {
        outputFormat: outputFormat as 'text' | 'json' | 'stream-json' | undefined,
        inputFormat: inputFormat as 'text' | 'stream-json' | undefined,
        verbose: Boolean(options.verbose),
        model: typeof options.model === 'string' ? options.model : undefined,
        fallbackModel:
          typeof options.fallbackModel === 'string'
            ? options.fallbackModel
            : undefined,
        effort: typeof options.effort === 'string' ? options.effort : undefined,
        thinking: options.thinking as
          | 'enabled'
          | 'adaptive'
          | 'disabled'
          | undefined,
        maxThinkingTokens:
          typeof options.maxThinkingTokens === 'number'
            ? options.maxThinkingTokens
            : undefined,
        maxTurns:
          typeof options.maxTurns === 'number' ? options.maxTurns : undefined,
        maxBudgetUsd:
          typeof options.maxBudgetUsd === 'number'
            ? options.maxBudgetUsd
            : undefined,
        taskBudget:
          typeof options.taskBudget === 'number'
            ? options.taskBudget
            : undefined,
        systemPrompt:
          typeof options.systemPrompt === 'string'
            ? options.systemPrompt
            : undefined,
        appendSystemPrompt:
          typeof options.appendSystemPrompt === 'string'
            ? options.appendSystemPrompt
            : undefined,
        betas: Array.isArray(options.betas)
          ? (options.betas as string[])
          : undefined,
        addDir: Array.isArray(options.addDir)
          ? (options.addDir as string[])
          : undefined,
        permissionMode,
        dangerouslySkipPermissions: Boolean(options.dangerouslySkipPermissions),
        includePartialMessages: Boolean(options.includePartialMessages),
        replayUserMessages: Boolean(options.replayUserMessages),
        jsonSchema:
          typeof options.jsonSchema === 'string'
            ? options.jsonSchema
            : undefined,
        tools: Array.isArray(options.tools)
          ? (options.tools as string[])
          : undefined,
        allowedTools: Array.isArray(options.allowedTools)
          ? (options.allowedTools as string[])
          : undefined,
        disallowedTools: Array.isArray(options.disallowedTools)
          ? (options.disallowedTools as string[])
          : undefined,
        mcpConfig: Array.isArray(options.mcpConfig)
          ? (options.mcpConfig as string[])
          : undefined,
        strictMcpConfig: Boolean(options.strictMcpConfig),
        continue: Boolean(options.continue),
        resume:
          typeof options.resume === 'string' || typeof options.resume === 'boolean'
            ? options.resume
            : undefined,
        forkSession: Boolean(options.forkSession),
        resumeSessionAt:
          typeof options.resumeSessionAt === 'string'
            ? options.resumeSessionAt
            : undefined,
        rewindFiles:
          typeof options.rewindFiles === 'string'
            ? options.rewindFiles
            : undefined,
      })
      return
    }

    if (runtimeHooks.onInteractiveRun) {
      await runtimeHooks.onInteractiveRun(prompt, options)
      return
    }

    const { launchInteractiveRepl } = await import('./repl_launcher.js')
    await launchInteractiveRepl(prompt, options)
    }

    if (workloadTag) {
      await runWithWorkload(workloadTag, executeAction)
    } else {
      await executeAction()
    }
  })

  return program
}

export async function main(argv: string[] = process.argv): Promise<void> {
  profileCheckpoint('main_function_start')
  process.env.NoDefaultCurrentDirectoryInExePath = '1'
  initializeWarningHandler()

  process.on('exit', resetCursor)
  process.on('SIGINT', () => {
    if (argv.includes('-p') || argv.includes('--print')) {
      return
    }
    process.exit(0)
  })
  profileCheckpoint('main_warning_handler_initialized')

  const cliArgs = argv.slice(2)
  const hasPrintFlag = cliArgs.includes('-p') || cliArgs.includes('--print')
  const hasInitOnlyFlag = cliArgs.includes('--init-only')
  const hasSdkUrl = cliArgs.some(arg => arg.startsWith('--sdk-url'))
  const isNonInteractive =
    hasPrintFlag || hasInitOnlyFlag || hasSdkUrl || !process.stdout.isTTY

  if (isNonInteractive) {
    stopCapturingEarlyInput()
  }

  setIsInteractive(!isNonInteractive)
  initializeEntrypoint(isNonInteractive)
  determineClientType(isNonInteractive)
  profileCheckpoint('main_client_type_determined')

  eagerLoadSettings(argv)
  profileCheckpoint('main_before_run')

  const program = createCliProgram(argv)
  await program.parseAsync(argv)

  profileCheckpoint('main_after_run')
  profileReport()
}
