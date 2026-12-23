/**
 * Terminal application auto-detection and Shift+Enter multi-line keybinding
 * configuration across VS Code, Cursor, Windsurf, Kitty, WezTerm,
 * Windows Terminal, iTerm2, and Apple Terminal.
 */

import { mkdir, readFile, writeFile } from 'fs/promises'
import { dirname } from 'path'
import { addItemToJsoncArray, safeParseJsonc } from '../json.js'
import { jsonStringify } from '../slow_operations.js'
import {
  backupConfigFile,
  getDefaultTerminalConfigPath,
  restoreLatestBackup,
  type SupportedTerminalConfigTarget,
} from './backup.js'

export type DetectedTerminalApp =
  | 'vscode'
  | 'cursor'
  | 'windsurf'
  | 'kitty'
  | 'wezterm'
  | 'windows-terminal'
  | 'iterm2'
  | 'apple-terminal'
  | 'unknown'

const KNOWN_TERMINALS: readonly SupportedTerminalConfigTarget[] = [
  'vscode',
  'cursor',
  'windsurf',
  'kitty',
  'wezterm',
  'windows-terminal',
  'iterm2',
  'apple-terminal',
]

export function detectTerminalApp(
  env?: NodeJS.ProcessEnv,
): DetectedTerminalApp {
  const e = env ?? process.env
  const termProgram = (e.TERM_PROGRAM ?? '').trim()
  const lowerProgram = termProgram.toLowerCase()
  const askPass = (e.VSCODE_GIT_ASKPASS_MAIN ?? '').toLowerCase()
  const ipcHook = (e.VSCODE_IPC_HOOK_CLI ?? '').toLowerCase()

  if (
    lowerProgram === 'cursor' ||
    Boolean(e.CURSOR_TRACE_ID) ||
    askPass.includes('cursor') ||
    ipcHook.includes('cursor')
  ) {
    return 'cursor'
  }

  if (
    lowerProgram === 'windsurf' ||
    Boolean(e.WINDSURF_IPC_HOOK) ||
    askPass.includes('windsurf') ||
    (e.CODEIUM_EDITOR_APP_ROOT ?? '').toLowerCase().includes('windsurf')
  ) {
    return 'windsurf'
  }

  if (
    lowerProgram === 'vscode' ||
    Boolean(e.VSCODE_PID) ||
    Boolean(e.VSCODE_IPC_HOOK_CLI) ||
    Boolean(e.VSCODE_GIT_IPC_HANDLE)
  ) {
    return 'vscode'
  }

  if (
    lowerProgram === 'kitty' ||
    Boolean(e.KITTY_WINDOW_ID) ||
    Boolean(e.KITTY_PID) ||
    (e.TERM ?? '').toLowerCase() === 'xterm-kitty'
  ) {
    return 'kitty'
  }

  if (
    lowerProgram === 'wezterm' ||
    Boolean(e.WEZTERM_PANE) ||
    Boolean(e.WEZTERM_EXECUTABLE)
  ) {
    return 'wezterm'
  }

  if (
    Boolean(e.WT_SESSION) ||
    Boolean(e.WT_PROFILE_ID) ||
    lowerProgram === 'windows-terminal' ||
    lowerProgram === 'windowsterminal'
  ) {
    return 'windows-terminal'
  }

  if (
    termProgram === 'iTerm.app' ||
    lowerProgram === 'iterm2' ||
    e.LC_TERMINAL === 'iTerm2' ||
    Boolean(e.ITERM_SESSION_ID)
  ) {
    return 'iterm2'
  }

  if (termProgram === 'Apple_Terminal' || lowerProgram === 'apple-terminal') {
    return 'apple-terminal'
  }

  return 'unknown'
}

export interface ConfigureTerminalShiftEnterOptions {
  terminal?: DetectedTerminalApp
  configPathOverride?: string
  backupDir?: string
  dryRun?: boolean
}

export interface ConfigureTerminalShiftEnterResult {
  configured: boolean
  terminal: string
  configPath?: string
  backupPath?: string | null
  instructions: string
}

interface VsCodeKeybindingEntry {
  key?: string
  command?: string
  args?: { text?: string }
  when?: string
}

async function readOptionalUtf8(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, 'utf-8')
  } catch {
    return null
  }
}

async function configureVsCodeFamily(
  terminal: 'vscode' | 'cursor' | 'windsurf',
  configPath: string,
  backupDir?: string,
  dryRun?: boolean,
): Promise<ConfigureTerminalShiftEnterResult> {
  const existingRaw = await readOptionalUtf8(configPath)
  const parsed = existingRaw ? safeParseJsonc(existingRaw) : []
  const bindings: VsCodeKeybindingEntry[] = Array.isArray(parsed)
    ? (parsed as VsCodeKeybindingEntry[])
    : []

  const alreadyHasBinding = bindings.some(
    b =>
      b &&
      typeof b === 'object' &&
      b.key?.toLowerCase() === 'shift+enter' &&
      b.command === 'workbench.action.terminal.sendSequence' &&
      b.when === 'terminalFocus',
  )

  if (alreadyHasBinding) {
    return {
      configured: true,
      terminal,
      configPath,
      backupPath: null,
      instructions: `Shift+Enter keybinding is already configured for ${terminal} in ${configPath}.`,
    }
  }

  if (dryRun) {
    return {
      configured: false,
      terminal,
      configPath,
      backupPath: null,
      instructions: `[Dry Run] Would configure Shift+Enter keybinding for ${terminal} in ${configPath}.`,
    }
  }

  const backupPath = await backupConfigFile(configPath, backupDir)
  const newBinding = {
    key: 'shift+enter',
    command: 'workbench.action.terminal.sendSequence',
    args: { text: '\u001b\r' },
    when: 'terminalFocus',
  }

  const updated = addItemToJsoncArray(existingRaw ?? '[]', newBinding)
  await mkdir(dirname(configPath), { recursive: true })
  await writeFile(configPath, `${updated.trimEnd()}\n`, 'utf-8')

  return {
    configured: true,
    terminal,
    configPath,
    backupPath,
    instructions: `Configured Shift+Enter keybinding for ${terminal} in ${configPath}.`,
  }
}

async function configureKitty(
  configPath: string,
  backupDir?: string,
  dryRun?: boolean,
): Promise<ConfigureTerminalShiftEnterResult> {
  const existingRaw = await readOptionalUtf8(configPath)
  const ruleLine = 'map shift+enter send_text all \\x1b\\r'

  if (existingRaw && /^\s*map\s+shift\+enter\b/im.test(existingRaw)) {
    return {
      configured: true,
      terminal: 'kitty',
      configPath,
      backupPath: null,
      instructions: `Shift+Enter mapping is already present in ${configPath}.`,
    }
  }

  if (dryRun) {
    return {
      configured: false,
      terminal: 'kitty',
      configPath,
      backupPath: null,
      instructions: `[Dry Run] Would append "${ruleLine}" to ${configPath}.`,
    }
  }

  const backupPath = await backupConfigFile(configPath, backupDir)
  const prefix =
    existingRaw && existingRaw.length > 0
      ? existingRaw.endsWith('\n')
        ? existingRaw
        : `${existingRaw}\n`
      : ''
  await mkdir(dirname(configPath), { recursive: true })
  await writeFile(configPath, `${prefix}${ruleLine}\n`, 'utf-8')

  return {
    configured: true,
    terminal: 'kitty',
    configPath,
    backupPath,
    instructions: `Configured Shift+Enter mapping for Kitty in ${configPath}.`,
  }
}

async function configureWezTerm(
  configPath: string,
  backupDir?: string,
  dryRun?: boolean,
): Promise<ConfigureTerminalShiftEnterResult> {
  const existingRaw = await readOptionalUtf8(configPath)
  const marker = 'SendString("\\x1b\\r")'

  if (
    existingRaw &&
    (existingRaw.includes(marker) ||
      (/key\s*=\s*["']Enter["']/.test(existingRaw) &&
        /mods\s*=\s*["']SHIFT["']/.test(existingRaw)))
  ) {
    return {
      configured: true,
      terminal: 'wezterm',
      configPath,
      backupPath: null,
      instructions: `Shift+Enter keybinding is already configured for WezTerm in ${configPath}.`,
    }
  }

  if (dryRun) {
    return {
      configured: false,
      terminal: 'wezterm',
      configPath,
      backupPath: null,
      instructions: `[Dry Run] Would configure Shift+Enter keybinding for WezTerm in ${configPath}.`,
    }
  }

  const backupPath = await backupConfigFile(configPath, backupDir)
  let updated: string
  if (!existingRaw || !existingRaw.trim()) {
    updated = [
      "local wezterm = require 'wezterm'",
      'local config = wezterm.config_builder and wezterm.config_builder() or {}',
      'config.keys = {',
      '  { key = "Enter", mods = "SHIFT", action = wezterm.action.SendString("\\x1b\\r") },',
      '}',
      'return config',
      '',
    ].join('\n')
  } else if (/\breturn\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*$/.test(existingRaw.trim())) {
    const match = /\breturn\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*$/.exec(
      existingRaw.trim(),
    )
    const varName = match?.[1] ?? 'config'
    const injection = [
      `${varName}.keys = ${varName}.keys or {}`,
      `table.insert(${varName}.keys, { key = "Enter", mods = "SHIFT", action = (require 'wezterm').action.SendString("\\x1b\\r") })`,
    ].join('\n')
    updated = existingRaw.replace(
      /\breturn\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*$/,
      `${injection}\nreturn $1\n`,
    )
  } else {
    updated = `${existingRaw.trimEnd()}\n-- Copilot CLI Shift+Enter binding:\n-- { key = "Enter", mods = "SHIFT", action = wezterm.action.SendString("\\x1b\\r") }\n`
  }

  await mkdir(dirname(configPath), { recursive: true })
  await writeFile(configPath, updated, 'utf-8')

  return {
    configured: true,
    terminal: 'wezterm',
    configPath,
    backupPath,
    instructions: `Configured Shift+Enter keybinding for WezTerm in ${configPath}.`,
  }
}

interface WindowsTerminalAction {
  command?: unknown
  id?: string
  keys?: string | string[]
}

async function configureWindowsTerminal(
  configPath: string,
  backupDir?: string,
  dryRun?: boolean,
): Promise<ConfigureTerminalShiftEnterResult> {
  const existingRaw = await readOptionalUtf8(configPath)
  const parsed = existingRaw ? safeParseJsonc(existingRaw) : {}
  const root: Record<string, unknown> =
    parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? { ...(parsed as Record<string, unknown>) }
      : {}

  const actions = Array.isArray(root.actions)
    ? ([...root.actions] as WindowsTerminalAction[])
    : []

  const hasBinding = actions.some(action => {
    if (!action || typeof action !== 'object') return false
    const keys = Array.isArray(action.keys)
      ? action.keys
      : typeof action.keys === 'string'
        ? [action.keys]
        : []
    return keys.some(k => k.toLowerCase() === 'shift+enter')
  })

  if (hasBinding) {
    return {
      configured: true,
      terminal: 'windows-terminal',
      configPath,
      backupPath: null,
      instructions: `Shift+Enter action is already configured for Windows Terminal in ${configPath}.`,
    }
  }

  if (dryRun) {
    return {
      configured: false,
      terminal: 'windows-terminal',
      configPath,
      backupPath: null,
      instructions: `[Dry Run] Would add Shift+Enter sendInput action to ${configPath}.`,
    }
  }

  const backupPath = await backupConfigFile(configPath, backupDir)
  const actionId = 'User.sendInput.copilotShiftEnter'
  actions.push({
    command: {
      action: 'sendInput',
      input: '\u001b\r',
    },
    id: actionId,
    keys: 'shift+enter',
  })
  root.actions = actions

  if (Array.isArray(root.keybindings)) {
    const keybindings = [...(root.keybindings as Array<Record<string, unknown>>)]
    const hasKeybindingEntry = keybindings.some(
      kb =>
        kb &&
        typeof kb === 'object' &&
        typeof kb.keys === 'string' &&
        kb.keys.toLowerCase() === 'shift+enter',
    )
    if (!hasKeybindingEntry) {
      keybindings.push({ id: actionId, keys: 'shift+enter' })
      root.keybindings = keybindings
    }
  }

  await mkdir(dirname(configPath), { recursive: true })
  await writeFile(configPath, `${jsonStringify(root, null, 2)}\n`, 'utf-8')

  return {
    configured: true,
    terminal: 'windows-terminal',
    configPath,
    backupPath,
    instructions: `Configured Shift+Enter keybinding for Windows Terminal in ${configPath}.`,
  }
}

async function configureITerm2(
  configPath: string,
  backupDir?: string,
  dryRun?: boolean,
): Promise<ConfigureTerminalShiftEnterResult> {
  const existingRaw = await readOptionalUtf8(configPath)
  if (existingRaw && existingRaw.includes('0xd-0x20000')) {
    return {
      configured: true,
      terminal: 'iterm2',
      configPath,
      backupPath: null,
      instructions: `Shift+Enter dynamic profile is already configured for iTerm2 in ${configPath}.`,
    }
  }

  if (dryRun) {
    return {
      configured: false,
      terminal: 'iterm2',
      configPath,
      backupPath: null,
      instructions: `[Dry Run] Would write iTerm2 Dynamic Profile Shift+Enter binding to ${configPath}.`,
    }
  }

  const backupPath = await backupConfigFile(configPath, backupDir)
  const profilePayload = {
    Profiles: [
      {
        Name: 'Copilot CLI Shift+Enter',
        Guid: 'copilot-cli-shift-enter-profile',
        'Keyboard Map': {
          '0xd-0x20000': {
            Action: 12,
            Text: '\u001b\r',
          },
        },
      },
    ],
  }

  await mkdir(dirname(configPath), { recursive: true })
  await writeFile(
    configPath,
    `${jsonStringify(profilePayload, null, 2)}\n`,
    'utf-8',
  )

  return {
    configured: true,
    terminal: 'iterm2',
    configPath,
    backupPath,
    instructions: `Configured iTerm2 Shift+Enter Dynamic Profile in ${configPath} (iTerm2 also supports CSI u natively).`,
  }
}

async function configureAppleTerminal(
  configPath: string,
  backupDir?: string,
  dryRun?: boolean,
): Promise<ConfigureTerminalShiftEnterResult> {
  const existingRaw = await readOptionalUtf8(configPath)
  if (
    existingRaw &&
    existingRaw.includes('<key>useOptionAsMetaKey</key>') &&
    existingRaw.includes('<true/>')
  ) {
    return {
      configured: true,
      terminal: 'apple-terminal',
      configPath,
      backupPath: null,
      instructions: `Option-as-Meta is already enabled for Apple Terminal in ${configPath}.`,
    }
  }

  if (dryRun) {
    return {
      configured: false,
      terminal: 'apple-terminal',
      configPath,
      backupPath: null,
      instructions: `[Dry Run] Would enable useOptionAsMetaKey for Apple Terminal in ${configPath}.`,
    }
  }

  const backupPath = await backupConfigFile(configPath, backupDir)
  let updatedPlist: string
  if (existingRaw && existingRaw.includes('</dict>')) {
    updatedPlist = existingRaw.replace(
      /<\/dict>\s*<\/plist>\s*$/,
      '  <key>useOptionAsMetaKey</key>\n  <true/>\n</dict>\n</plist>\n',
    )
    if (updatedPlist === existingRaw) {
      updatedPlist = existingRaw.replace(
        /<\/dict>/,
        '  <key>useOptionAsMetaKey</key>\n  <true/>\n</dict>',
      )
    }
  } else {
    updatedPlist = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0">',
      '<dict>',
      '  <key>useOptionAsMetaKey</key>',
      '  <true/>',
      '</dict>',
      '</plist>',
      '',
    ].join('\n')
  }

  await mkdir(dirname(configPath), { recursive: true })
  await writeFile(configPath, updatedPlist, 'utf-8')

  return {
    configured: true,
    terminal: 'apple-terminal',
    configPath,
    backupPath,
    instructions: `Enabled Option-as-Meta in Apple Terminal profile (${configPath}). Use Option+Enter for newlines.`,
  }
}

export async function configureTerminalShiftEnter(
  opts?: ConfigureTerminalShiftEnterOptions,
): Promise<ConfigureTerminalShiftEnterResult> {
  const terminal = opts?.terminal ?? detectTerminalApp()

  if (terminal === 'unknown') {
    return {
      configured: false,
      terminal: 'unknown',
      backupPath: null,
      instructions:
        'Unable to auto-detect a supported terminal application. Use backslash (\\) + Enter for multi-line prompts, or specify a terminal explicitly (vscode, cursor, windsurf, kitty, wezterm, windows-terminal, iterm2, apple-terminal).',
    }
  }

  const configPath =
    opts?.configPathOverride ?? getDefaultTerminalConfigPath(terminal)

  switch (terminal) {
    case 'vscode':
    case 'cursor':
    case 'windsurf':
      return configureVsCodeFamily(
        terminal,
        configPath,
        opts?.backupDir,
        opts?.dryRun,
      )
    case 'kitty':
      return configureKitty(configPath, opts?.backupDir, opts?.dryRun)
    case 'wezterm':
      return configureWezTerm(configPath, opts?.backupDir, opts?.dryRun)
    case 'windows-terminal':
      return configureWindowsTerminal(configPath, opts?.backupDir, opts?.dryRun)
    case 'iterm2':
      return configureITerm2(configPath, opts?.backupDir, opts?.dryRun)
    case 'apple-terminal':
      return configureAppleTerminal(configPath, opts?.backupDir, opts?.dryRun)
  }
}

function isKnownTerminal(value: string): value is SupportedTerminalConfigTarget {
  return (KNOWN_TERMINALS as readonly string[]).includes(value)
}

function tokenizeCliArgs(raw: string): string[] {
  const tokens: string[] = []
  const regex = /"([^"]*)"|'([^']*)'|(\S+)/g
  let match: RegExpExecArray | null
  while ((match = regex.exec(raw)) !== null) {
    tokens.push(match[1] ?? match[2] ?? match[3] ?? '')
  }
  return tokens
}

export async function runTerminalSetup(rawArgs?: string): Promise<string> {
  const tokens = tokenizeCliArgs((rawArgs ?? '').trim())

  let terminal: DetectedTerminalApp | undefined
  let configPathOverride: string | undefined
  let backupDir: string | undefined
  let dryRun = false
  let restore = false

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!
    if (tok === '--dry-run') {
      dryRun = true
    } else if (tok === '--restore') {
      restore = true
    } else if (tok === '--terminal' && tokens[i + 1]) {
      const candidate = tokens[++i]!.toLowerCase()
      if (isKnownTerminal(candidate)) {
        terminal = candidate
      }
    } else if (tok === '--config' && tokens[i + 1]) {
      configPathOverride = tokens[++i]!
    } else if (tok === '--backup-dir' && tokens[i + 1]) {
      backupDir = tokens[++i]!
    } else if (!tok.startsWith('-') && isKnownTerminal(tok.toLowerCase())) {
      terminal = tok.toLowerCase() as SupportedTerminalConfigTarget
    }
  }

  const resolvedTerminal = terminal ?? detectTerminalApp()

  if (restore) {
    if (resolvedTerminal === 'unknown' && !configPathOverride) {
      return 'Cannot restore terminal configuration: unknown terminal and no --config path provided.'
    }
    const targetPath =
      configPathOverride ??
      getDefaultTerminalConfigPath(
        resolvedTerminal as SupportedTerminalConfigTarget,
      )
    const restored = await restoreLatestBackup(targetPath, backupDir)
    return restored
      ? `Restored latest backup for ${targetPath}.`
      : `No backup found to restore for ${targetPath}.`
  }

  const res = await configureTerminalShiftEnter({
    terminal: resolvedTerminal,
    configPathOverride,
    backupDir,
    dryRun,
  })

  if (res.backupPath) {
    return `${res.instructions}\nBackup saved to: ${res.backupPath}`
  }
  return res.instructions
}
