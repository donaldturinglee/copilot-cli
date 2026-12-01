import React, { useCallback, useState } from 'react'
import { Box } from '../ink/components/box.js'
import { Link } from '../ink/components/link.js'
import { Text } from '../ink/components/text.js'
import { SelectMulti } from './custom_select/select_multi.js'
import { Byline } from './design_system/byline.js'
import { Dialog } from './design_system/dialog.js'
import { KeyboardShortcutHint } from './design_system/keyboard_shortcut_hint.js'
import { ThemedText } from './design_system/themed_text.js'

export type Workflow = 'claude' | 'claude-review'

interface WorkflowOption {
  value: Workflow
  label: string
}

export interface WorkflowMultiselectDialogProps {
  onSubmit: (selectedWorkflows: Workflow[]) => void
  defaultSelections: Workflow[]
}

const WORKFLOWS: readonly WorkflowOption[] = [
  {
    value: 'claude',
    label: '@Claude Code - Tag @claude in issues and PR comments',
  },
  {
    value: 'claude-review',
    label: 'Claude Code Review - Automated code review on new PRs',
  },
]

export function WorkflowMultiselectDialog({
  onSubmit,
  defaultSelections,
}: WorkflowMultiselectDialogProps): React.ReactNode {
  const [showError, setShowError] = useState(false)

  const handleSubmit = useCallback(
    (selectedValues: Workflow[]) => {
      if (selectedValues.length === 0) {
        setShowError(true)
        return
      }
      setShowError(false)
      onSubmit(selectedValues)
    },
    [onSubmit],
  )

  const handleChange = useCallback(() => {
    setShowError(false)
  }, [])

  const handleCancel = useCallback(() => {
    setShowError(true)
  }, [])

  const footer = (
    <Byline>
      <KeyboardShortcutHint shortcut="↑↓" action="navigate" />
      <KeyboardShortcutHint shortcut="Space" action="toggle" />
      <KeyboardShortcutHint shortcut="Enter" action="confirm" />
      <KeyboardShortcutHint shortcut="Esc" action="cancel" />
    </Byline>
  )

  return (
    <Dialog
      title="Select GitHub workflows to install"
      subtitle="We'll create a workflow file in your repository for each one you select."
      onCancel={handleCancel}
      footer={footer}
    >
      <Box>
        <Text dimColor>
          More workflow examples (issue triage, CI fixes, etc.) at:{' '}
          <Link url="https://github.com/anthropics/claude-code-action/blob/main/examples/">
            https://github.com/anthropics/claude-code-action/blob/main/examples/
          </Link>
        </Text>
      </Box>

      <SelectMulti
        options={WORKFLOWS.map(workflow => ({
          label: workflow.label,
          value: workflow.value,
        }))}
        defaultValues={defaultSelections}
        onSubmit={handleSubmit}
        onChange={handleChange}
        onCancel={handleCancel}
      />

      {showError ? (
        <Box>
          <ThemedText color="error">
            You must select at least one workflow to continue
          </ThemedText>
        </Box>
      ) : null}
    </Dialog>
  )
}
