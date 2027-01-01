import React, { useCallback, useState } from 'react'
import { Box } from '../ink/components/box.js'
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
  onCancel?: () => void
}

const WORKFLOWS: readonly WorkflowOption[] = [
  {
    value: 'claude',
    label: '@copilot - Tag @copilot in issues and PR comments',
  },
  {
    value: 'claude-review',
    label: 'Copilot Code Review - Automated code review on new PRs',
  },
]

export function WorkflowMultiselectDialog({
  onSubmit,
  defaultSelections,
  onCancel,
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
    if (onCancel) {
      onCancel()
      return
    }
    setShowError(true)
  }, [onCancel])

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
          Each selected workflow installs a GitHub Actions `.yml` file under
          `.github/workflows/`.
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
