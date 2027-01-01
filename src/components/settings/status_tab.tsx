import figures from 'figures'
import React, { useEffect, useMemo, useState } from 'react'
import { getSessionId } from '../../bootstrap/state.js'
import { getActiveIdeConnection } from '../../commands/ide/index.js'
import {
  getProviderCredentialStatus,
  getProviderDefinition,
  resolveActiveProviderState,
} from '../../commands/provider/index.js'
import { getCommandRuntime } from '../../commands/session_commands.js'
import { getMacroVersion } from '../../constants/version.js'
import { Box } from '../../ink/components/box.js'
import { useAppState } from '../../state/app_state.js'
import type { LocalJsxCommandContext } from '../../types/command.js'
import { getMemoryFiles } from '../../utilities/claudemd.js'
import { getCwd } from '../../utilities/cwd.js'
import { runDoctorDiagnostics } from '../../utilities/doctor_diagnostic.js'
import { getDisplayedEffortLevel } from '../../utilities/effort.js'
import { getDefaultMainLoopModel } from '../../utilities/model/model.js'
import { getSettingsFilePathForSource } from '../../utilities/settings/settings.js'
import { ThemedText } from '../design_system/themed_text.js'

export type StatusProperty = {
  label: string
  value: React.ReactNode | string | React.ReactNode[]
}

export type StatusTabProps = {
  context?: LocalJsxCommandContext
}

function PropertyValue({
  value,
}: {
  value: StatusProperty['value']
}): React.ReactNode {
  if (Array.isArray(value)) {
    return (
      <Box flexWrap="wrap" columnGap={1} flexShrink={99}>
        {value.map((item, i) => (
          <ThemedText key={i}>
            {item}
            {i < value.length - 1 ? ',' : ''}
          </ThemedText>
        ))}
      </Box>
    )
  }
  if (typeof value === 'string') {
    return <ThemedText>{value}</ThemedText>
  }
  return value
}

export function StatusTab({ context }: StatusTabProps): React.ReactNode {
  const mainLoopModel = useAppState(s => s.mainLoopModel)
  const sessionModel = useAppState(s => s.mainLoopModelForSession)
  const effortValue = useAppState(s => s.effortValue)
  const permMode = useAppState(s => s.toolPermissionContext.mode)
  const mcpClients = useAppState(s => s.mcp.clients)
  const settings = useAppState(s => s.settings)

  const [memoryPaths, setMemoryPaths] = useState<string[] | null>(null)

  useEffect(() => {
    let cancelled = false
    void getMemoryFiles()
      .then(files => {
        if (!cancelled) {
          setMemoryPaths(files.map(f => f.path))
        }
      })
      .catch(() => {
        if (!cancelled) setMemoryPaths([])
      })
    return () => {
      cancelled = true
    }
  }, [])

  const runtime = context ? getCommandRuntime(context) : undefined
  const sessionTitle = runtime?.getSessionTitle?.()
  const sessionTags = runtime?.getSessionTags?.() ?? []

  const providerState = useMemo(
    () => resolveActiveProviderState(context),
    [context, mainLoopModel, sessionModel, settings],
  )
  const providerDef = getProviderDefinition(providerState.activeProvider)
  const credStatus = getProviderCredentialStatus(providerState.activeProvider)

  const activeModel =
    sessionModel ?? mainLoopModel ?? getDefaultMainLoopModel()
  const displayedEffort = getDisplayedEffortLevel(activeModel, effortValue)
  const modelDisplay = displayedEffort
    ? `${activeModel} (${displayedEffort} effort)`
    : activeModel

  const primaryProperties = useMemo<StatusProperty[]>(() => {
    const sid = getSessionId() || '(ephemeral)'
    const nameNode = sessionTitle ? (
      sessionTags.length > 0 ? (
        `${sessionTitle} (${sessionTags.map(t => `#${t}`).join(' ')})`
      ) : (
        sessionTitle
      )
    ) : (
      <ThemedText dimColor>/rename to add a name</ThemedText>
    )

    const credColor = credStatus.configured ? 'success' : 'warning'
    const providerNode = (
      <Box flexDirection="row" gap={1}>
        <ThemedText>
          {providerDef?.label ?? providerState.activeProvider} (
          {providerState.activeProvider})
        </ThemedText>
        <ThemedText color={credColor}>{credStatus.badge}</ThemedText>
      </Box>
    )

    return [
      { label: 'Version', value: getMacroVersion() },
      { label: 'Session name', value: nameNode },
      { label: 'Session ID', value: sid },
      { label: 'cwd', value: getCwd() },
      { label: 'API provider', value: providerNode },
      { label: 'API endpoint', value: providerState.activeBaseUrl },
    ]
  }, [
    credStatus.badge,
    credStatus.configured,
    providerDef?.label,
    providerState.activeBaseUrl,
    providerState.activeProvider,
    sessionTags,
    sessionTitle,
  ])

  const secondaryProperties = useMemo<StatusProperty[]>(() => {
    const activeIde = getActiveIdeConnection()
    const ideNode = activeIde ? (
      <ThemedText color="success">
        ● Connected to {activeIde.info.name} (port {activeIde.info.port})
      </ThemedText>
    ) : (
      <ThemedText dimColor>None · /ide to connect</ThemedText>
    )

    const visibleMcp = mcpClients.filter(c => c.name !== 'ide')
    const mcpNode: StatusProperty['value'] =
      visibleMcp.length === 0 ? (
        <ThemedText dimColor>None configured · /mcp</ThemedText>
      ) : (
        visibleMcp.map(client => {
          const connected = client.type === 'connected'
          const disabled = client.type === 'disabled'
          const symbol = connected ? '●' : disabled ? '○' : '✗'
          const tone = connected
            ? 'success'
            : disabled
              ? 'inactive'
              : 'error'
          return (
            <ThemedText key={client.name} color={tone}>
              {symbol} {client.name}
            </ThemedText>
          )
        })
      )

    const sandboxEnabled = Boolean(settings.sandbox?.enabled)
    const sandboxLabel = sandboxEnabled ? 'enabled' : 'disabled'

    const memoryNode: StatusProperty['value'] =
      memoryPaths === null ? (
        <ThemedText dimColor>scanning…</ThemedText>
      ) : memoryPaths.length === 0 ? (
        <ThemedText dimColor>None · /memory to create INSTRUCTIONS.md</ThemedText>
      ) : (
        `${memoryPaths.length} loaded (${memoryPaths.slice(0, 2).join(', ')}${
          memoryPaths.length > 2 ? ', …' : ''
        })`
      )

    const sources: string[] = []
    for (const src of [
      'userSettings',
      'projectSettings',
      'localSettings',
    ] as const) {
      const p = getSettingsFilePathForSource(src)
      if (p) {
        sources.push(
          src === 'userSettings'
            ? 'User settings'
            : src === 'projectSettings'
              ? 'Project settings'
              : 'Local settings',
        )
      }
    }

    return [
      { label: 'Model', value: modelDisplay },
      { label: 'Permission mode', value: permMode },
      { label: 'IDE', value: ideNode },
      { label: 'MCP servers', value: mcpNode },
      { label: 'Sandbox', value: sandboxLabel },
      { label: 'Memory', value: memoryNode },
      {
        label: 'Setting sources',
        value: sources.join(', ') || 'Defaults',
      },
    ]
  }, [mcpClients, memoryPaths, modelDisplay, permMode, settings.sandbox?.enabled])

  const diagnostics = useMemo(() => {
    try {
      const report = runDoctorDiagnostics()
      return report.checks.filter(c => c.status !== 'pass')
    } catch {
      return []
    }
  }, [])

  const sections = [primaryProperties, secondaryProperties]

  return (
    <Box flexDirection="column" gap={1}>
      {sections.map(
        (properties, idx) =>
          properties.length > 0 && (
            <Box key={idx} flexDirection="column">
              {properties.map(({ label, value }, j) => (
                <Box key={j} flexDirection="row" gap={1} flexShrink={0}>
                  <ThemedText bold>{label}:</ThemedText>
                  <PropertyValue value={value} />
                </Box>
              ))}
            </Box>
          ),
      )}

      {diagnostics.length > 0 ? (
        <Box flexDirection="column">
          <ThemedText bold>System Diagnostics</ThemedText>
          {diagnostics.map((diag, i) => (
            <Box key={i} flexDirection="row" gap={1} paddingX={1}>
              <ThemedText color={diag.status === 'fail' ? 'error' : 'warning'}>
                {figures.warning}
              </ThemedText>
              <ThemedText wrap="wrap">
                {diag.label}: {diag.detail}
              </ThemedText>
            </Box>
          ))}
        </Box>
      ) : null}

      <ThemedText dimColor>
        Tab/←/→ to switch tabs · Esc to cancel
      </ThemedText>
    </Box>
  )
}
