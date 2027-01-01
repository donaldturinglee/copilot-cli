import React from 'react'
import {
  getLatestIdeSelection,
  publishIdeSelection,
  resetIdeSelectionBusForTests,
} from '../../hooks/use_ide_selection.js'
import type {
  Command,
  LocalCommandResult,
  LocalJsxCommandContext,
} from '../../types/command.js'
import { getCwd } from '../../utilities/cwd.js'
import {
  type DetectedIdeInfo,
  discoverIdeLockfiles,
  type IdeBridgeCallbacks,
  IdeBridgeClient,
} from '../../utilities/ide.js'
import { getCommandRuntime } from '../session_commands.js'
import {
  IdePicker,
  type IdePickerAction,
  type IdePickerProps,
} from './ide_picker.js'

export { IdePicker, type IdePickerAction, type IdePickerProps }

export type ActiveIdeConnection = {
  info: DetectedIdeInfo
  client: IdeBridgeClient
  connectedAt: string
}

export type IdeClientFactory = (
  info: DetectedIdeInfo,
  callbacks: IdeBridgeCallbacks,
) => IdeBridgeClient

let activeConnection: ActiveIdeConnection | null = null
let ideClientFactoryOverride: IdeClientFactory | undefined
let ideLockDirOverride: string | undefined

export function setIdeClientFactoryForTests(
  factory: IdeClientFactory | undefined,
): void {
  ideClientFactoryOverride = factory
}

export function setIdeLockfileDirOverrideForTests(
  lockDir: string | undefined,
): void {
  ideLockDirOverride = lockDir
}

export function getActiveIdeConnection(): ActiveIdeConnection | null {
  if (activeConnection && !activeConnection.client.isConnected()) {
    activeConnection = null
  }
  return activeConnection
}

export function disconnectActiveIde(): ActiveIdeConnection | null {
  const prev = activeConnection
  activeConnection = null
  if (prev) {
    prev.client.disconnect()
  }
  publishIdeSelection(null)
  return prev
}

export function resetIdeConnectionStateForTests(): void {
  disconnectActiveIde()
  ideClientFactoryOverride = undefined
  ideLockDirOverride = undefined
  resetIdeSelectionBusForTests()
}

export async function connectToIdeInstance(
  info: DetectedIdeInfo,
  clientFactory?: IdeClientFactory,
): Promise<boolean> {
  if (activeConnection) {
    disconnectActiveIde()
  }

  const callbacks: IdeBridgeCallbacks = {
    onSelectionChanged: selection => {
      publishIdeSelection(selection)
    },
    onDisconnect: () => {
      if (activeConnection?.info.port === info.port) {
        activeConnection = null
      }
    },
  }

  const factory =
    clientFactory ??
    ideClientFactoryOverride ??
    ((target, cb) => new IdeBridgeClient(target, cb))

  const client = factory(info, callbacks)
  const connected = await client.connect()
  if (!connected) {
    return false
  }

  activeConnection = {
    info,
    client,
    connectedAt: new Date().toISOString(),
  }
  return true
}

function formatDetectedLine(
  info: DetectedIdeInfo,
  connectedPort: number | null,
): string {
  const badge = connectedPort === info.port ? ' [connected]' : ''
  const folders = info.workspaceFolders.join(', ') || 'global'
  return `  • ${info.name} (port ${info.port}, ${folders})${badge}`
}

async function callIdeCommand(
  rawArgs = '',
  context?: LocalJsxCommandContext,
): Promise<LocalCommandResult> {
  const trimmed = rawArgs.trim()
  const runtime = context ? getCommandRuntime(context) : undefined
  const cwd = getCwd()
  const current = getActiveIdeConnection()

  if (!trimmed && runtime?.openCommandOverlay) {
    const detected = discoverIdeLockfiles(ideLockDirOverride, cwd)
    runtime.openCommandOverlay(
      React.createElement(IdePicker, {
        instances: detected,
        connectedPort: current?.info.port ?? null,
        onConnect: info => connectToIdeInstance(info),
        onDisconnect: () => {
          disconnectActiveIde()
        },
        onOpenDiffTest: async info => {
          const active =
            getActiveIdeConnection()?.info.port === info.port
              ? getActiveIdeConnection()
              : (await connectToIdeInstance(info))
                ? getActiveIdeConnection()
                : null
          if (!active) return false
          const res = await active.client.openDiff({
            oldFilePath: 'preview.ts',
            newFilePath: 'preview.ts',
            newFileContents: '// Copilot CLI IDE bridge diff test\n',
            tabName: 'Copilot Diff Preview',
          })
          return Boolean(res)
        },
        onDone: summary => runtime.closeCommandOverlay?.(summary),
        onCancel: () =>
          runtime.closeCommandOverlay?.(undefined, { display: 'skip' }),
      }),
    )
    return { type: 'skip' }
  }

  const tokens = trimmed.split(/\s+/).filter(Boolean)
  const subcommand = (tokens[0] ?? 'list').toLowerCase()

  if (subcommand === 'list') {
    const detected = discoverIdeLockfiles(ideLockDirOverride, cwd)
    if (detected.length === 0) {
      return {
        type: 'text',
        value: 'No running IDE bridge instances detected for this workspace.',
      }
    }
    const lines = detected.map(d =>
      formatDetectedLine(d, current?.info.port ?? null),
    )
    return {
      type: 'text',
      value: `Detected IDE instances:\n${lines.join('\n')}`,
    }
  }

  if (subcommand === 'status') {
    const detected = discoverIdeLockfiles(ideLockDirOverride, cwd)
    if (!current) {
      return {
        type: 'text',
        value: `IDE bridge status: disconnected (${detected.length} workspace instance${detected.length === 1 ? '' : 's'} available).`,
      }
    }
    const latestSel = getLatestIdeSelection()
    const selectionSummary = latestSel
      ? `\n  • Active editor: ${latestSel.filePath}${
          latestSel.startLine !== undefined
            ? `:${latestSel.startLine}${
                latestSel.endLine !== undefined &&
                latestSel.endLine !== latestSel.startLine
                  ? `-${latestSel.endLine}`
                  : ''
              }`
            : ''
        }`
      : ''
    return {
      type: 'text',
      value:
        `IDE bridge status: connected\n` +
        `  • IDE: ${current.info.name} (port ${current.info.port})\n` +
        `  • Endpoint: ${current.info.url}\n` +
        `  • Workspaces: ${current.info.workspaceFolders.join(', ') || 'global'}` +
        selectionSummary,
    }
  }

  if (subcommand === 'connect') {
    const portArg = tokens[1]
    const workspaceDetected = discoverIdeLockfiles(ideLockDirOverride, cwd)
    const allDetected = portArg
      ? discoverIdeLockfiles(ideLockDirOverride)
      : workspaceDetected

    let target: DetectedIdeInfo | undefined
    if (portArg !== undefined) {
      const portNum = Number.parseInt(portArg, 10)
      if (!Number.isSafeInteger(portNum) || portNum <= 0) {
        return {
          type: 'text',
          value: `Invalid IDE port "${portArg}". Usage: /ide connect [port]`,
        }
      }
      target =
        workspaceDetected.find(d => d.port === portNum) ??
        allDetected.find(d => d.port === portNum)
      if (!target) {
        return {
          type: 'text',
          value: `No IDE bridge lockfile found for port ${portNum}.`,
        }
      }
    } else {
      target = workspaceDetected[0]
      if (!target) {
        return {
          type: 'text',
          value:
            'No running IDE bridge instances detected for this workspace to connect.',
        }
      }
    }

    const ok = await connectToIdeInstance(target)
    if (!ok) {
      return {
        type: 'text',
        value: `Failed to connect to ${target.name} on port ${target.port}.`,
      }
    }
    return {
      type: 'text',
      value: `Connected to ${target.name} on port ${target.port} (${target.workspaceFolders.join(', ') || 'global'}).`,
    }
  }

  if (subcommand === 'disconnect') {
    const prev = disconnectActiveIde()
    if (!prev) {
      return {
        type: 'text',
        value: 'No active IDE bridge connection to disconnect.',
      }
    }
    return {
      type: 'text',
      value: `Disconnected from ${prev.info.name} (port ${prev.info.port}).`,
    }
  }

  return {
    type: 'text',
    value:
      `Unknown /ide subcommand "${subcommand}". Available subcommands:\n` +
      '  • /ide [list] — list detected IDE bridge instances\n' +
      '  • /ide status — show active IDE connection status\n' +
      '  • /ide connect [port] — connect to a running IDE bridge\n' +
      '  • /ide disconnect — close the active IDE connection',
  }
}

export const ideCommand: Command = {
  type: 'local',
  name: 'ide',
  description:
    'List, inspect status, connect, or disconnect VS Code / JetBrains IDE integrations',
  argumentHint: '[list|status|connect [port]|disconnect]',
  supportsNonInteractive: true,
  load: async () => ({
    call: (args, context) => callIdeCommand(args, context),
  }),
}
