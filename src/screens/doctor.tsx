import React, { useMemo } from 'react'
import { DiagnosticsDisplay } from '../components/diagnostics_display.js'
import { Dialog } from '../components/design_system/dialog.js'
import { ThemedText } from '../components/design_system/themed_text.js'
import { KeybindingWarnings } from '../components/keybinding_warnings.js'
import { McpParsingWarnings } from '../components/mcp/mcp_parsing_warnings.js'
import { ValidationErrorsList } from '../components/validation_errors_list.js'
import { Box } from '../ink/components/box.js'
import type { McpConfigWarning } from '../services/mcp/types.js'
import { useOptionalAppState } from '../state/app_state.js'
import {
  type DoctorReport,
  runDoctorDiagnostics,
} from '../utilities/doctor_diagnostic.js'

export type DoctorScreenProps = {
  report?: DoctorReport
  mcpWarnings?: readonly McpConfigWarning[]
  cwd?: string
  onDone: (summary?: string) => void
}

/**
 * Interactive `/doctor` diagnostic screen showing environment, settings,
 * keybindings, MCP/plugin warnings, and workspace health checks.
 */
export function Doctor({
  report,
  mcpWarnings = [],
  cwd,
  onDone,
}: DoctorScreenProps): React.ReactNode {
  const resolved = useMemo(
    () => report ?? runDoctorDiagnostics({ cwd }),
    [report, cwd],
  )
  const pluginErrors =
    useOptionalAppState(s => s.plugins?.errors) ?? []

  return (
    <Dialog
      title={`Copilot CLI Doctor v${resolved.version}`}
      subtitle={
        resolved.hasFailures
          ? 'Issues detected — review failed checks below'
          : 'All critical checks passed'
      }
      borderColor={resolved.hasFailures ? 'error' : 'success'}
      overlayId="doctor-screen"
      dismissOnEnter={true}
      onCancel={() => onDone(undefined)}
    >
      <Box flexDirection="column" gap={1}>
        <DiagnosticsDisplay checks={resolved.checks} />
        {resolved.settingsValidationErrors &&
        resolved.settingsValidationErrors.length > 0 ? (
          <ValidationErrorsList
            title="Settings validation warnings:"
            errors={resolved.settingsValidationErrors}
          />
        ) : null}
        {resolved.keybindingWarnings &&
        resolved.keybindingWarnings.length > 0 ? (
          <KeybindingWarnings warnings={resolved.keybindingWarnings} />
        ) : null}
        {mcpWarnings.length > 0 ? (
          <McpParsingWarnings warnings={mcpWarnings} />
        ) : null}
        {pluginErrors.length > 0 ? (
          <Box flexDirection="column">
            <ThemedText color="warning" bold>
              Plugin load warnings ({pluginErrors.length}):
            </ThemedText>
            {pluginErrors.slice(0, 5).map((err, i) => (
              <ThemedText key={i} color="warning">
                • {typeof err === 'string' ? err : JSON.stringify(err)}
              </ThemedText>
            ))}
          </Box>
        ) : null}
        <ThemedText
          color={resolved.hasFailures ? 'error' : 'success'}
          bold
        >
          {resolved.hasFailures
            ? 'Doctor found issues that require attention.'
            : 'Everything looks healthy!'}
        </ThemedText>
      </Box>
    </Dialog>
  )
}
