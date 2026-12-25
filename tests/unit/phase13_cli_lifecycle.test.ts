import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import axios from 'axios'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import {
  addToInMemoryErrorLog,
  resetStateForTests,
} from '../../src/bootstrap/state.js'
import { completionHandler } from '../../src/cli/handlers/completion.js'
import {
  type DiagnosticLogBundle,
  logErrorHandler,
  logExportHandler,
  rollbackHandler,
  upHandler,
} from '../../src/cli/handlers/lifecycle.js'
import {
  buildSshRemoteCommand,
  parseDirectConnectUrl,
  serverOpenHandler,
  serverSshHandler,
  startDirectConnectServer,
} from '../../src/cli/handlers/server.js'
import {
  taskCreateHandler,
  taskDeleteHandler,
  taskDirHandler,
  taskGetHandler,
  taskListHandler,
  taskUpdateHandler,
} from '../../src/cli/handlers/tasks.js'
import { createDirectConnectSession } from '../../src/server/create_direct_connect_session.js'
import { DirectConnectSessionManager } from '../../src/server/direct_connect_manager.js'
import type { Message } from '../../src/types/message.js'
import {
  DEFAULT_CLI_SUBCOMMANDS,
  generateShellCompletion,
  type SupportedShell,
} from '../../src/utilities/bash/shell_completion.js'
import { logError, resetErrorLogForTesting } from '../../src/utilities/log.js'
import {
  computeSha256Hex,
  detectPackageManager,
  downloadReleaseBinary,
  getPackageManagerUpgradeCommand,
  installVersionBinary,
  listInstalledVersions,
  rollbackInstalledVersion,
  verifySha256Checksum,
} from '../../src/utilities/native_installer/index.js'
import type { TaskItem } from '../../src/utilities/tasks.js'
import {
  backupConfigFile,
  configureTerminalShiftEnter,
  detectTerminalApp,
  getDefaultTerminalConfigPath,
  restoreLatestBackup,
  runTerminalSetup,
} from '../../src/utilities/terminal_setup/index.js'

describe('Phase 13 Unit: CLI Subcommands, Completion, Self-Updater, Logs & Terminal Setup', () => {
  const tempDirs: string[] = []
  const cleanups: Array<() => Promise<void>> = []
  const originalClaudeConfigDir = process.env.COPILOT_CONFIG_DIR
  const originalDisableErrorReporting = process.env.DISABLE_ERROR_REPORTING

  async function createTempDir(prefix: string): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), prefix))
    tempDirs.push(dir)
    return dir
  }

  beforeEach(() => {
    process.exitCode = 0
  })

  afterEach(async () => {
    process.exitCode = 0
    if (originalClaudeConfigDir === undefined) {
      delete process.env.COPILOT_CONFIG_DIR
    } else {
      process.env.COPILOT_CONFIG_DIR = originalClaudeConfigDir
    }
    if (originalDisableErrorReporting === undefined) {
      delete process.env.DISABLE_ERROR_REPORTING
    } else {
      process.env.DISABLE_ERROR_REPORTING = originalDisableErrorReporting
    }
    resetErrorLogForTesting()
    if (process.env.NODE_ENV === 'test') {
      resetStateForTests()
    }

    while (cleanups.length > 0) {
      const fn = cleanups.pop()
      if (fn) {
        await fn()
      }
    }

    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()
      if (dir) {
        await rm(dir, { recursive: true, force: true }).catch(() => {})
      }
    }
  })

  describe('1. Non-interactive CLI Task CRUD Handlers', () => {
    test('creates, lists, filters, inspects, updates dependencies, and deletes tasks', async () => {
      const configDir = await createTempDir('copilot-p13-tasks-')
      process.env.COPILOT_CONFIG_DIR = configDir
      const listId = 'phase13-board'

      const dirPath = await taskDirHandler({ listId, silent: true })
      expect(dirPath).toContain('tasks')
      expect(dirPath).toContain(listId)

      const emptyText = await taskListHandler({ listId, silent: true })
      expect(emptyText).toBe('No tasks found.')

      const rawT1 = await taskCreateHandler('Design DirectConnect protocol', {
        description: 'Define HTTP and WS NDJSON wire format',
        owner: 'alice',
        status: 'in_progress',
        listId,
        json: true,
        silent: true,
      })
      const t1 = JSON.parse(rawT1) as TaskItem
      expect(t1.id).toBe('1')
      expect(t1.subject).toBe('Design DirectConnect protocol')
      expect(t1.owner).toBe('alice')
      expect(t1.status).toBe('in_progress')

      const rawT2 = await taskCreateHandler('Implement shell completions', {
        description: 'Support bash, zsh, fish, powershell',
        owner: 'bob',
        blockedBy: ['1'],
        listId,
        json: true,
        silent: true,
      })
      const t2 = JSON.parse(rawT2) as TaskItem
      expect(t2.id).toBe('2')
      expect(t2.blockedBy).toEqual(['1'])

      // Reciprocal blocks link on task 1 should be updated automatically
      const t1Fetched = JSON.parse(
        await taskGetHandler('1', { listId, json: true, silent: true }),
      ) as TaskItem
      expect(t1Fetched.blocks).toEqual(['2'])

      const humanDetails = await taskGetHandler('2', { listId, silent: true })
      expect(humanDetails).toContain('Task #2: Implement shell completions')
      expect(humanDetails).toContain('Blocked by: 1')

      // Filter list by owner and status
      const aliceOnly = JSON.parse(
        await taskListHandler({
          listId,
          owner: 'alice',
          json: true,
          silent: true,
        }),
      ) as TaskItem[]
      expect(aliceOnly).toHaveLength(1)
      expect(aliceOnly[0]?.id).toBe('1')

      const pendingOnly = JSON.parse(
        await taskListHandler({
          listId,
          status: 'pending',
          json: true,
          silent: true,
        }),
      ) as TaskItem[]
      expect(pendingOnly).toHaveLength(1)
      expect(pendingOnly[0]?.id).toBe('2')

      // Update task 2: clear owner, complete status, remove blocker
      const updatedRaw = await taskUpdateHandler('2', {
        subject: 'Ship all 4 shell completions',
        status: 'completed',
        clearOwner: true,
        removeBlockedBy: ['1'],
        listId,
        json: true,
        silent: true,
      })
      const t2Updated = JSON.parse(updatedRaw) as TaskItem
      expect(t2Updated.subject).toBe('Ship all 4 shell completions')
      expect(t2Updated.status).toBe('completed')
      expect(t2Updated.owner).toBeUndefined()
      expect(t2Updated.blockedBy).toEqual([])

      // Reciprocal blocks on task 1 should also be cleared
      const t1AfterUnblock = JSON.parse(
        await taskGetHandler('1', { listId, json: true, silent: true }),
      ) as TaskItem
      expect(t1AfterUnblock.blocks).toEqual([])

      // Delete task 1 and verify missing task error
      const delMsg = await taskDeleteHandler('1', { listId, silent: true })
      expect(delMsg).toContain('Deleted task #1')
      await expect(
        taskGetHandler('1', { listId, silent: true }),
      ).rejects.toThrow(/not found/)
    })
  })

  describe('2. DirectConnect HTTP + WebSocket Server, URL Parser & SSH Command Builder', () => {
    test('runs full DirectConnectSessionManager HTTP + WS roundtrip and control_request interrupt', async () => {
      const server = await startDirectConnectServer({
        host: '127.0.0.1',
        port: 0,
        authToken: 'secret-dc-token',
        onPrompt: async (sessionId, text) =>
          `[${sessionId.slice(0, 6)}] Processed: ${text}`,
      })
      cleanups.push(() => server.close())

      // Health endpoint reports 0 active sessions initially
      const healthBefore = await axios.get<{ ok: boolean; sessions: number }>(
        `${server.url}/health`,
      )
      expect(healthBefore.status).toBe(200)
      expect(healthBefore.data).toEqual({ ok: true, sessions: 0 })

      // Unauthorized POST /sessions is rejected with 401
      await expect(
        axios.post(`${server.url}/sessions`, { work_dir: '/workspace' }),
      ).rejects.toThrow(/401/)

      // Authorized session creation succeeds
      const created = await createDirectConnectSession({
        serverUrl: server.url,
        authToken: 'secret-dc-token',
        workingDirectory: '/workspace/project',
      })
      expect(created.sessionId.length).toBeGreaterThan(8)
      expect(created.wsUrl).toBe(
        `${server.wsBaseUrl}/ws/${encodeURIComponent(created.sessionId)}`,
      )

      const healthAfter = await axios.get<{ ok: boolean; sessions: number }>(
        `${server.url}/health`,
      )
      expect(healthAfter.data.sessions).toBe(1)

      // Connect DirectConnectSessionManager and perform prompt + interrupt roundtrips
      const receivedMessages: Message[] = []
      let resultCount = 0

      await new Promise<void>((resolve, reject) => {
        const manager = new DirectConnectSessionManager(
          created.config,
          created.wsUrl,
          {
            onConnected: () => {
              void manager.sendMessage('Run diagnostics')
            },
            onMessage: msg => {
              receivedMessages.push(msg)
            },
            onPermissionRequest: () => {},
            onResult: response => {
              resultCount += 1
              if (resultCount === 1) {
                // After first assistant turn completes, test interrupt control_request
                manager.sendInterrupt()
              } else if (response && response.type === 'control_response') {
                manager.disconnect()
                resolve()
              }
            },
            onError: err => {
              manager.disconnect()
              reject(err)
            },
          },
        )
        manager.connect()
      })

      expect(receivedMessages).toHaveLength(1)
      const assistantMsg = receivedMessages[0]!
      expect(assistantMsg.type).toBe('assistant')
      if (assistantMsg.type === 'assistant') {
        const firstBlock = assistantMsg.message.content[0]
        expect(firstBlock?.type).toBe('text')
        if (firstBlock?.type === 'text') {
          expect(firstBlock.text).toContain('Processed: Run diagnostics')
        }
      }

      // Test serverOpenHandler with prompt over cc:// URL
      const ccUrl = `cc://${server.host}:${server.port}`
      const opened = await serverOpenHandler(ccUrl, {
        authToken: 'secret-dc-token',
        prompt: 'Ping via open',
      })
      expect(opened.sessionId.length).toBeGreaterThan(8)
      expect(opened.wsUrl).toContain(`/ws/${opened.sessionId}`)
    })

    test('parses cc://, ws://, wss://, http://, and https:// DirectConnect URLs', () => {
      expect(parseDirectConnectUrl('cc://127.0.0.1:8787/sess-42')).toEqual({
        serverUrl: 'http://127.0.0.1:8787',
        sessionId: 'sess-42',
      })
      expect(parseDirectConnectUrl('cc://127.0.0.1:8787')).toEqual({
        serverUrl: 'http://127.0.0.1:8787',
      })
      expect(parseDirectConnectUrl('ws://localhost:9001/ws/alpha-1')).toEqual({
        serverUrl: 'http://localhost:9001',
        sessionId: 'alpha-1',
      })
      expect(
        parseDirectConnectUrl('wss://agent.example.com:8443/ws/secure-9'),
      ).toEqual({
        serverUrl: 'https://agent.example.com:8443',
        sessionId: 'secure-9',
      })
      expect(
        parseDirectConnectUrl('https://agent.example.com/sessions/s-99'),
      ).toEqual({
        serverUrl: 'https://agent.example.com',
        sessionId: 's-99',
      })
      expect(() => parseDirectConnectUrl('ftp://example.com/abc')).toThrow(
        /Unsupported DirectConnect URL scheme/,
      )
    })

    test('builds safe SSH remote commands and supports dry-run execution', async () => {
      const simple = buildSshRemoteCommand('dev@box.internal')
      expect(simple).toEqual({
        command: 'ssh',
        args: ['-t', 'dev@box.internal', 'copilot'],
      })

      const withOpts = buildSshRemoteCommand(
        'ubuntu@10.0.0.5',
        "/srv/app's dir",
        {
          port: 2222,
          identityFile: '/home/me/.ssh/id_ed25519',
          remoteBin: '/usr/local/bin/copilot',
        },
      )
      expect(withOpts).toEqual({
        command: 'ssh',
        args: [
          '-t',
          '-p',
          '2222',
          '-i',
          '/home/me/.ssh/id_ed25519',
          'ubuntu@10.0.0.5',
          `cd '/srv/app'\\''s dir' && /usr/local/bin/copilot`,
        ],
      })

      // Reject SSH option injection in host argument
      expect(() => buildSshRemoteCommand('-oProxyCommand=evil')).toThrow(
        /must not start with "-"/,
      )

      const dryRunOut = await serverSshHandler('dev@example.org', '/work', {
        port: 2200,
        dryRun: true,
      })
      expect(dryRunOut).toContain('ssh -t -p 2200 dev@example.org')
      expect(dryRunOut).toContain('/work')
    })
  })

  describe('3. Shell Autocompletion Generator (bash, zsh, fish, powershell)', () => {
    test('generates complete completion scripts for all 4 shells covering all subcommands', async () => {
      const shells: SupportedShell[] = ['bash', 'zsh', 'fish', 'powershell']

      for (const shell of shells) {
        const script = generateShellCompletion(shell)
        for (const sub of DEFAULT_CLI_SUBCOMMANDS) {
          expect(script).toContain(sub)
        }
        expect(script).toContain('--model')
        expect(script).toContain('--permission-mode')
      }

      expect(generateShellCompletion('bash')).toContain(
        'complete -F _copilot_completions copilot',
      )
      expect(generateShellCompletion('zsh')).toContain('#compdef copilot')
      expect(generateShellCompletion('zsh')).toContain(
        'compdef _copilot copilot',
      )
      expect(generateShellCompletion('fish')).toContain(
        'complete -c copilot -n "__fish_use_subcommand"',
      )
      expect(generateShellCompletion('powershell')).toContain(
        "Register-ArgumentCompleter -Native -CommandName 'copilot'",
      )

      // Custom spec support
      const customFish = generateShellCompletion('fish', {
        binName: 'my-agent',
        subcommands: ['task', 'server'],
        globalFlags: ['--verbose', '-v'],
      })
      expect(customFish).toContain('complete -c my-agent -f')
      expect(customFish).toContain('-a "task"')
      expect(customFish).toContain('-l "verbose"')

      // Handler validation
      const fromHandler = await completionHandler('ZSH', { silent: true })
      expect(fromHandler).toContain('#compdef copilot')
      await expect(
        completionHandler('tcsh', { silent: true }),
      ).rejects.toThrow(/Unsupported shell/)
    })
  })

  describe('4. Binary Self-Updater, Checksums, Version Rollback & Package Manager Detection', () => {
    test('verifies SHA-256 checksums and downloads release binaries with validation', async () => {
      const payload = Buffer.from('copilot-native-binary-v1.4.2-contents')
      const digest = computeSha256Hex(payload)

      expect(verifySha256Checksum(payload, digest)).toBe(true)
      expect(verifySha256Checksum(payload, `sha256:${digest.toUpperCase()}`)).toBe(
        true,
      )
      expect(verifySha256Checksum(payload, '0'.repeat(64))).toBe(false)
      expect(verifySha256Checksum(payload, 'not-hex')).toBe(false)

      const mockFetch = (async (input: string | URL | Request) => {
        const url = typeof input === 'string' ? input : input.toString()
        if (url.endsWith('/latest')) {
          return new Response(
            JSON.stringify({ version: '1.4.2', sha256: digest }),
            { status: 200 },
          )
        }
        return new Response(payload, { status: 200 })
      }) as typeof fetch

      const downloaded = await downloadReleaseBinary({
        version: 'latest',
        baseUrl: 'https://releases.example.test',
        fetchFn: mockFetch,
      })
      expect(downloaded.version).toBe('1.4.2')
      expect(downloaded.sha256).toBe(digest)
      expect(downloaded.data.equals(payload)).toBe(true)

      await expect(
        downloadReleaseBinary({
          version: '1.4.2',
          baseUrl: 'https://releases.example.test',
          expectedSha256: 'f'.repeat(64),
          fetchFn: mockFetch,
        }),
      ).rejects.toThrow(/SHA-256 checksum mismatch/)
    })

    test('lists installed versions newest-first and rolls back active launcher atomically', async () => {
      const baseDir = await createTempDir('copilot-p13-installer-')

      await installVersionBinary({
        version: '1.1.0',
        binaryContent: 'binary-v1.1.0',
        baseDirOverride: baseDir,
      })
      await installVersionBinary({
        version: '1.3.0',
        binaryContent: 'binary-v1.3.0',
        baseDirOverride: baseDir,
      })

      const versions = await listInstalledVersions(baseDir)
      expect(versions).toEqual(['1.3.0', '1.1.0'])

      const checkOut = await upHandler({
        baseDirOverride: baseDir,
        checkOnly: true,
        silent: true,
      })
      expect(checkOut).toContain('1.3.0, 1.1.0')

      const rbResult = await rollbackInstalledVersion({
        currentVersion: '1.3.0',
        baseDirOverride: baseDir,
      })
      expect(rbResult.success).toBe(true)
      expect(rbResult.activeVersion).toBe('1.1.0')
      expect(rbResult.launcherPath).toBeDefined()

      const launcherContent = await readFile(rbResult.launcherPath!, 'utf-8')
      expect(launcherContent).toBe('binary-v1.1.0')

      // Roll forward explicitly via rollbackHandler(targetVersion)
      const rbForwardMsg = await rollbackHandler('1.3.0', {
        baseDirOverride: baseDir,
        silent: true,
      })
      expect(rbForwardMsg).toContain('1.3.0')
      expect(await readFile(rbResult.launcherPath!, 'utf-8')).toBe(
        'binary-v1.3.0',
      )
    })

    test('detects all 7 package managers and returns upgrade commands', () => {
      expect(
        detectPackageManager({
          execPath: '/opt/homebrew/Cellar/copilot/1.0.0/bin/copilot',
        }),
      ).toBe('homebrew')
      expect(
        detectPackageManager({
          execPath:
            'C:\\Users\\dev\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Copilot\\copilot.exe',
        }),
      ).toBe('winget')
      expect(
        detectPackageManager({
          execPath: 'C:\\Users\\dev\\scoop\\apps\\copilot\\current\\copilot.exe',
        }),
      ).toBe('scoop')
      expect(
        detectPackageManager({
          execPath: '/usr/bin/copilot',
        }),
      ).toBe('apt')
      expect(
        detectPackageManager({
          execPath: '/usr/local/lib/node_modules/copilot-cli/dist/cli.js',
        }),
      ).toBe('npm')
      expect(
        detectPackageManager({
          execPath: '/home/dev/.bun/bin/copilot',
        }),
      ).toBe('bun')
      expect(
        detectPackageManager({
          execPath: '/home/dev/.local/share/claude/versions/1.2.0/claude',
        }),
      ).toBe('native')

      expect(getPackageManagerUpgradeCommand('homebrew')).toBe(
        'brew upgrade copilot',
      )
      expect(getPackageManagerUpgradeCommand('winget')).toBe(
        'winget upgrade copilot',
      )
      expect(getPackageManagerUpgradeCommand('scoop')).toBe(
        'scoop update copilot',
      )
      expect(getPackageManagerUpgradeCommand('apt')).toContain('apt')
      expect(getPackageManagerUpgradeCommand('npm')).toContain('npm install -g')
      expect(getPackageManagerUpgradeCommand('bun')).toContain('bun update -g')
      expect(getPackageManagerUpgradeCommand('native')).toBeNull()
    })
  })

  describe('5. Diagnostic Error Log & Bundle Export Handlers', () => {
    test('reads bootstrap & runtime error logs and exports diagnostic bundle', async () => {
      delete process.env.DISABLE_ERROR_REPORTING
      addToInMemoryErrorLog({
        error: 'Bootstrap config parse warning',
        timestamp: '2026-12-23T08:00:00.000Z',
      })
      logError(new Error('Simulated MCP transport failure'))

      const textErrors = await logErrorHandler({ silent: true })
      expect(textErrors).toContain('Bootstrap config parse warning')
      expect(textErrors).toContain('Simulated MCP transport failure')

      const limitedJson = JSON.parse(
        await logErrorHandler({ limit: 1, json: true, silent: true }),
      ) as Array<{ error: string }>
      expect(limitedJson).toHaveLength(1)
      expect(limitedJson[0]?.error).toContain('Simulated MCP transport failure')

      // Export to stdout string (no outputPath)
      const stdoutBundleRaw = await logExportHandler(undefined, {
        sessionId: 'sess-export-test',
        cwd: '/tmp/demo-workspace',
        silent: true,
      })
      const stdoutBundle = JSON.parse(stdoutBundleRaw) as DiagnosticLogBundle
      expect(stdoutBundle.sessionId).toBe('sess-export-test')
      expect(stdoutBundle.cwd).toBe('/tmp/demo-workspace')
      expect(stdoutBundle.errors.length).toBeGreaterThanOrEqual(2)

      // Export to file in temp directory
      const outDir = await createTempDir('copilot-p13-logs-')
      const bundlePath = join(outDir, 'nested', 'diagnostics.json')
      const exportMsg = await logExportHandler(bundlePath, {
        sessionId: 'sess-file-test',
        silent: true,
      })
      expect(exportMsg).toContain(bundlePath)

      const fileBundle = JSON.parse(
        await readFile(bundlePath, 'utf-8'),
      ) as DiagnosticLogBundle
      expect(fileBundle.sessionId).toBe('sess-file-test')
      expect(fileBundle.errors.length).toBeGreaterThanOrEqual(2)
    })
  })

  describe('6. Terminal Auto-Detection, Shift+Enter Setup & Backup/Restore', () => {
    test('detects all supported terminal applications from environment variables', () => {
      expect(detectTerminalApp({ TERM_PROGRAM: 'vscode' })).toBe('vscode')
      expect(
        detectTerminalApp({
          TERM_PROGRAM: 'vscode',
          CURSOR_TRACE_ID: 'trace-123',
        }),
      ).toBe('cursor')
      expect(
        detectTerminalApp({
          TERM_PROGRAM: 'vscode',
          WINDSURF_IPC_HOOK: '/tmp/ws.sock',
        }),
      ).toBe('windsurf')
      expect(detectTerminalApp({ KITTY_WINDOW_ID: '1' })).toBe('kitty')
      expect(detectTerminalApp({ TERM_PROGRAM: 'WezTerm' })).toBe('wezterm')
      expect(detectTerminalApp({ WT_SESSION: 'guid-wt-1' })).toBe(
        'windows-terminal',
      )
      expect(detectTerminalApp({ TERM_PROGRAM: 'iTerm.app' })).toBe('iterm2')
      expect(detectTerminalApp({ TERM_PROGRAM: 'Apple_Terminal' })).toBe(
        'apple-terminal',
      )
      expect(detectTerminalApp({})).toBe('unknown')
    })

    test('backs up, configures idempotently, and restores terminal configs in temp directories', async () => {
      const tempRoot = await createTempDir('copilot-p13-term-')
      const backupDir = join(tempRoot, 'backups')

      // 1. VS Code keybindings with existing JSONC comment + sequential backups
      const vscodePath = join(tempRoot, 'Code', 'User', 'keybindings.json')
      const originalVsCode =
        '// User custom shortcuts\n[\n  { "key": "ctrl+k", "command": "workbench.action.terminal.clear" }\n]\n'
      await writeFile(
        join(tempRoot, 'seed.txt'),
        'seed',
        'utf-8',
      )
      expect(
        await backupConfigFile(join(tempRoot, 'nonexistent.json'), backupDir),
      ).toBeNull()

      const vscodeResDry = await configureTerminalShiftEnter({
        terminal: 'vscode',
        configPathOverride: vscodePath,
        backupDir,
        dryRun: true,
      })
      expect(vscodeResDry.configured).toBe(false)

      // Seed existing file so backup is exercised
      const firstCreate = await configureTerminalShiftEnter({
        terminal: 'vscode',
        configPathOverride: vscodePath,
        backupDir,
      })
      expect(firstCreate.configured).toBe(true)
      expect(firstCreate.backupPath).toBeNull()

      // Overwrite with commented JSONC, then configure again to test backup + comment preservation
      await writeFile(vscodePath, originalVsCode, 'utf-8')
      const vscodeConfigured = await configureTerminalShiftEnter({
        terminal: 'vscode',
        configPathOverride: vscodePath,
        backupDir,
      })
      expect(vscodeConfigured.configured).toBe(true)
      expect(vscodeConfigured.backupPath).toBeTruthy()

      const updatedVsCode = await readFile(vscodePath, 'utf-8')
      expect(updatedVsCode).toContain('// User custom shortcuts')
      expect(updatedVsCode).toContain('shift+enter')
      expect(updatedVsCode).toContain(
        'workbench.action.terminal.sendSequence',
      )

      // Idempotent second run produces no duplicate entry and no extra backup
      const secondRun = await configureTerminalShiftEnter({
        terminal: 'vscode',
        configPathOverride: vscodePath,
        backupDir,
      })
      expect(secondRun.configured).toBe(true)
      expect(secondRun.backupPath).toBeNull()

      // Restore latest backup and verify exact original JSONC restored
      const restored = await restoreLatestBackup(vscodePath, backupDir)
      expect(restored).toBe(true)
      expect(await readFile(vscodePath, 'utf-8')).toBe(originalVsCode)

      // 2. Windows Terminal settings.json
      const wtPath = join(tempRoot, 'wt', 'settings.json')
      await mkdir(dirname(wtPath), { recursive: true })
      await writeFile(
        wtPath,
        JSON.stringify({ defaultProfile: '{guid}', actions: [] }, null, 2),
        'utf-8',
      )
      const wtRes = await configureTerminalShiftEnter({
        terminal: 'windows-terminal',
        configPathOverride: wtPath,
        backupDir,
      })
      expect(wtRes.configured).toBe(true)
      expect(wtRes.backupPath).toBeTruthy()
      const wtJson = JSON.parse(await readFile(wtPath, 'utf-8')) as {
        actions: Array<{ keys: string }>
      }
      expect(wtJson.actions.some(a => a.keys === 'shift+enter')).toBe(true)

      // 3. Kitty, WezTerm, iTerm2 & Apple Terminal
      const kittyPath = join(tempRoot, 'kitty', 'kitty.conf')
      const kittyRes = await configureTerminalShiftEnter({
        terminal: 'kitty',
        configPathOverride: kittyPath,
        backupDir,
      })
      expect(kittyRes.configured).toBe(true)
      expect(await readFile(kittyPath, 'utf-8')).toContain(
        'map shift+enter send_text all \\x1b\\r',
      )

      const wezPath = join(tempRoot, 'wezterm', 'wezterm.lua')
      await mkdir(dirname(wezPath), { recursive: true })
      await writeFile(
        wezPath,
        "local wezterm = require 'wezterm'\nlocal config = {}\nreturn config\n",
        'utf-8',
      )
      const wezRes = await configureTerminalShiftEnter({
        terminal: 'wezterm',
        configPathOverride: wezPath,
        backupDir,
      })
      expect(wezRes.configured).toBe(true)
      expect(await readFile(wezPath, 'utf-8')).toContain(
        'SendString("\\x1b\\r")',
      )

      const itermPath = join(tempRoot, 'iterm2', 'profile.json')
      const itermRes = await configureTerminalShiftEnter({
        terminal: 'iterm2',
        configPathOverride: itermPath,
        backupDir,
      })
      expect(itermRes.configured).toBe(true)
      expect(await readFile(itermPath, 'utf-8')).toContain('0xd-0x20000')

      const applePath = join(tempRoot, 'apple', 'com.apple.Terminal.plist')
      const appleRes = await configureTerminalShiftEnter({
        terminal: 'apple-terminal',
        configPathOverride: applePath,
        backupDir,
      })
      expect(appleRes.configured).toBe(true)
      expect(await readFile(applePath, 'utf-8')).toContain(
        '<key>useOptionAsMetaKey</key>',
      )

      // Verify runTerminalSetup CLI arg parsing (--restore)
      const cliSetupOut = await runTerminalSetup(
        `--terminal wezterm --config "${wezPath}" --backup-dir "${backupDir}" --restore`,
      )
      expect(cliSetupOut).toContain('Restored latest backup')

      // Verify getDefaultTerminalConfigPath across platforms
      expect(
        getDefaultTerminalConfigPath('cursor', {
          platform: 'darwin',
          homeDir: '/Users/test',
        }),
      ).toContain('Cursor')
    })
  })
})
