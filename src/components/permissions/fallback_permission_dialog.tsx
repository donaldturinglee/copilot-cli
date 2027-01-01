import React, { useMemo, useState } from 'react'
import { Box } from '../../ink/components/box.js'
import { Select } from '../custom_select/select.js'
import { ThemedBox } from '../design_system/themed_box.js'
import { ThemedText } from '../design_system/themed_text.js'
import { PermissionDialog } from './permission_dialog.js'
import { buildAlwaysAllowUpdate } from './permission_persistence.js'
import type { PermissionDialogProps } from './types.js'

function formatDisplayToolName(toolName: string): string {
  if (toolName.startsWith('mcp__')) {
    const rest = toolName.slice(5)
    const sep = rest.indexOf('__')
    if (sep > 0) {
      return `MCP: ${rest.slice(0, sep)} / ${rest.slice(sep + 2)}`
    }
  }
  return `Tool use: ${toolName}`
}

export function FallbackPermissionDialog({
  request,
  width = 76,
  onResolve,
}: PermissionDialogProps): React.ReactNode {
  const [feedback, setFeedback] = useState('')

  const formattedEntries = useMemo(() => {
    const entries = Object.entries(request.input ?? {})
    if (entries.length === 0) return []
    return entries.slice(0, 8).map(([key, val]) => {
      const rendered =
        typeof val === 'string'
          ? val
          : (JSON.stringify(val) ?? String(val))
      const oneLine = rendered.replace(/\s+/g, ' ').trim()
      return `${key}: ${oneLine.length > 120 ? `${oneLine.slice(0, 119)}…` : oneLine}`
    })
  }, [request.input])

  return (
    <PermissionDialog
      title={formatDisplayToolName(request.toolName)}
      subtitle={request.askDecision?.message}
      color="permission"
      width={width}
      overlayId={`perm-${request.id}`}
      onCancel={() =>
        onResolve({
          behavior: 'deny',
          message: `User rejected ${request.toolName}.`,
        })
      }
    >
      <Box flexDirection="column" gap={1}>
        {formattedEntries.length > 0 ? (
          <ThemedBox paddingX={1} flexDirection="column">
            {formattedEntries.map((line, i) => (
              <ThemedText key={i} dimColor wrap="truncate-end">
                {line}
              </ThemedText>
            ))}
          </ThemedBox>
        ) : null}
        <ThemedText>Do you want to proceed?</ThemedText>
        <Select
          options={[
            { label: 'Yes', value: 'once' },
            {
              label: `Yes, always allow ${request.toolName}`,
              value: 'always_local',
              description: 'Save to .copilot/settings.local.json',
            },
            { label: 'No', value: 'deny' },
            {
              type: 'input',
              label: 'Tell Copilot what to do differently…',
              placeholder: 'Tell Copilot what to do differently…',
              value: 'deny_feedback',
              inputValue: feedback,
              onInputChange: setFeedback,
              onInputSubmit: text => {
                const clean = text.trim()
                onResolve({
                  behavior: 'deny',
                  message: clean
                    ? `User rejected ${request.toolName}: ${clean}`
                    : `User rejected ${request.toolName}.`,
                })
              },
            },
          ]}
          onChange={choice => {
            if (choice === 'once') onResolve({ behavior: 'allow' })
            else if (choice === 'always_local') {
              onResolve({
                behavior: 'allow',
                updatedPermissions: buildAlwaysAllowUpdate(
                  request.toolName,
                  request.input,
                  'localSettings',
                  request.askDecision?.suggestions,
                ),
                persistToDisk: true,
              })
            } else {
              onResolve({
                behavior: 'deny',
                message: `User rejected ${request.toolName}.`,
              })
            }
          }}
        />
      </Box>
    </PermissionDialog>
  )
}
