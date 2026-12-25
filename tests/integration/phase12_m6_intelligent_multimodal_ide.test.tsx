import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'fs/promises'
import type { AddressInfo } from 'net'
import { tmpdir } from 'os'
import { join } from 'path'
import { WebSocketServer } from 'ws'
import { isBuddyEnabled } from '../../src/buddy/index.js'
import { getAllCommands } from '../../src/commands.js'
import { isPromptSuggestionFeatureEnabled } from '../../src/services/prompt_suggestion/prompt_suggestion.js'
import { formatIdeSelectionContextXml } from '../../src/utilities/claude_code_hints.js'
import { isClaudeInChromeEnabled } from '../../src/utilities/claude_in_chrome/index.js'
import { isComputerUseEnabled } from '../../src/utilities/computer_use/index.js'
import {
  discoverIdeLockfiles,
  IdeBridgeClient,
  type IdeAtMentionEvent,
  type IdeSelectionEvent,
} from '../../src/utilities/ide.js'
import {
  checkWslDistroMatch,
  WindowsToWslConverter,
} from '../../src/utilities/ide_path_conversion.js'
import { isJetBrainsIde } from '../../src/utilities/jetbrains.js'
import { isVoiceModeEnabled } from '../../src/voice/voice_mode_enabled.js'

describe('Phase 12 M6 Milestone Integration: Deep IDE Bridge Sync & Zero Disabled-Feature Overhead', () => {
  const tempDirs: string[] = []
  const cleanups: Array<() => Promise<void>> = []

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()
      if (fn) await fn().catch(() => {})
    }
    while (tempDirs.length > 0) {
      const d = tempDirs.pop()
      if (d) await rm(d, { recursive: true, force: true }).catch(() => {})
    }
  })

  test('discovers IDE lockfile, connects IdeBridgeClient with auth header, syncs live selections & @-mentions, opens inline diffs, and preserves disabled-flag defaults', async () => {
    // 1. Verify all Phase 12 optional enhancements default to disabled with zero core-path regression
    expect(isPromptSuggestionFeatureEnabled()).toBe(false)
    expect(isVoiceModeEnabled()).toBe(false)
    expect(isBuddyEnabled()).toBe(false)
    expect(isClaudeInChromeEnabled()).toBe(false)
    expect(isComputerUseEnabled()).toBe(false)

    const cmds = getAllCommands()
    expect(cmds.some(c => c.name === 'ide')).toBe(true)
    expect(cmds.some(c => c.name === 'chrome')).toBe(false)
    // /voice command is registered lazily and hidden/disabled when VOICE_MODE=false
    const voiceCmd = cmds.find(c => c.name === 'voice')
    expect(voiceCmd?.isEnabled?.()).toBe(false)

    // 2. WSL <-> Windows IDE path conversion & JetBrains detection
    const converter = new WindowsToWslConverter('Ubuntu')
    expect(converter.toIdePath('/mnt/d/Labs/gamecrafters')).toBe(
      'D:\\Labs\\gamecrafters',
    )
    expect(
      checkWslDistroMatch('\\\\wsl.localhost\\Ubuntu\\home\\dev', 'Ubuntu'),
    ).toBe(true)
    expect(
      checkWslDistroMatch('\\\\wsl.localhost\\Debian\\home\\dev', 'Ubuntu'),
    ).toBe(false)
    expect(isJetBrainsIde('IntelliJ')).toBe(true)
    expect(isJetBrainsIde('VSCode')).toBe(false)

    // 3. Spin up mock IDE WebSocket JSON-RPC Bridge + lockfile
    let receivedIdeAuthHeader = ''
    const rpcCalls: Array<{ method: string; params: Record<string, unknown> }> = []
    let serverSocket: import('ws').WebSocket | null = null

    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
    const idePort = await new Promise<number>(resolve => {
      wss.on('listening', () => resolve((wss.address() as AddressInfo).port))
    })
    wss.on('connection', (ws, req) => {
      serverSocket = ws
      receivedIdeAuthHeader = String(
        req.headers['x-claude-code-ide-authorization'] ?? '',
      )
      ws.on('message', raw => {
        const msg = JSON.parse(raw.toString('utf8')) as {
          id?: number
          method?: string
          params?: Record<string, unknown>
        }
        if (typeof msg.id === 'number' && msg.method) {
          rpcCalls.push({ method: msg.method, params: msg.params ?? {} })
          ws.send(
            JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { opened: true, tab: msg.params?.['tab_name'] },
            }),
          )
        }
      })
    })
    cleanups.push(
      () => new Promise<void>(resolve => wss.close(() => resolve())),
    )

    const lockDir = await mkdtemp(join(tmpdir(), 'p12-ide-locks-'))
    const workspaceDir = await mkdtemp(join(tmpdir(), 'p12-ide-ws-'))
    tempDirs.push(lockDir, workspaceDir)

    await writeFile(
      join(lockDir, `${idePort}.lock`),
      JSON.stringify({
        ideName: 'Cursor',
        workspaceFolders: [workspaceDir],
        authToken: 'ide_secret_token_m6',
        pid: process.pid,
      }),
      'utf8',
    )

    const discovered = discoverIdeLockfiles(lockDir, join(workspaceDir, 'sub'))
    expect(discovered).toHaveLength(1)
    expect(discovered[0]?.name).toBe('Cursor')

    const selections: IdeSelectionEvent[] = []
    const mentions: IdeAtMentionEvent[] = []
    const bridge = new IdeBridgeClient(discovered[0]!, {
      onSelectionChanged: sel => selections.push(sel),
      onAtMentioned: m => mentions.push(m),
    })
    cleanups.push(async () => bridge.disconnect())

    expect(await bridge.connect()).toBe(true)
    expect(receivedIdeAuthHeader).toBe('ide_secret_token_m6')
    expect(serverSocket).not.toBeNull()

    // Push live selection + @-mention from IDE -> CLI
    serverSocket!.send(
      JSON.stringify({
        jsonrpc: '2.0',
        method: 'selection_changed',
        params: {
          filePath: 'src/query.ts',
          text: 'export async function* query(',
          startLine: 10,
          endLine: 15,
        },
      }),
    )
    serverSocket!.send(
      JSON.stringify({
        jsonrpc: '2.0',
        method: 'at_mentioned',
        params: {
          filePath: 'src/main.tsx',
          startLine: 42,
          endLine: 60,
        },
      }),
    )

    const waitSync = Date.now() + 2_000
    while ((selections.length === 0 || mentions.length === 0) && Date.now() < waitSync) {
      await new Promise(r => setTimeout(r, 20))
    }

    expect(selections).toEqual([
      {
        filePath: 'src/query.ts',
        text: 'export async function* query(',
        startLine: 10,
        endLine: 15,
      },
    ])
    expect(formatIdeSelectionContextXml(selections[0]!)).toContain(
      '<ide_selection file="src/query.ts" lines="10-15">',
    )
    expect(mentions).toEqual([
      { filePath: 'src/main.tsx', startLine: 42, endLine: 60 },
    ])

    // Open inline diff review in IDE
    const diffRes = await bridge.openDiff({
      oldFilePath: 'src/query.ts',
      newFilePath: 'src/query.ts',
      newFileContents: '// updated contents\n',
      tabName: 'Review query.ts',
    })
    expect(diffRes).toEqual({ opened: true, tab: 'Review query.ts' })
    expect(rpcCalls[0]?.method).toBe('openDiff')

    await bridge.closeAllDiffTabs()
    expect(rpcCalls[1]?.method).toBe('closeAllDiffTabs')
    bridge.disconnect()
  })
})
