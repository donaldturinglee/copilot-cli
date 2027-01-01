import React from 'react'
import { Box } from '../ink/components/box.js'
import { saveGlobalConfig } from '../utilities/config.js'
import { Select } from './custom_select/index.js'
import { Dialog } from './design_system/dialog.js'
import { ThemedText } from './design_system/themed_text.js'

export type ApproveApiKeyProps = {
  maskedKey: string
  envVarName?: string
  persist?: boolean
  onDecision: (approved: boolean) => void
}

export function ApproveApiKey({
  maskedKey,
  envVarName = 'API_KEY',
  persist = false,
  onDecision,
}: ApproveApiKeyProps): React.ReactNode {
  const handleDecision = (approved: boolean): void => {
    if (persist && maskedKey) {
      try {
        saveGlobalConfig(current => {
          const prevApproved = (
            current.customApiKeyResponses?.approved ?? []
          ).filter(k => k !== maskedKey)
          const prevRejected = (
            current.customApiKeyResponses?.rejected ?? []
          ).filter(k => k !== maskedKey)
          return {
            ...current,
            customApiKeyResponses: {
              approved: approved ? [...prevApproved, maskedKey] : prevApproved,
              rejected: approved ? prevRejected : [...prevRejected, maskedKey],
            },
          }
        })
      } catch {
        // ignore config write failure in read-only environments
      }
    }
    onDecision(approved)
  }

  return (
    <Dialog
      title={`Detected custom ${envVarName}`}
      subtitle={maskedKey}
      borderColor="warning"
      onCancel={() => handleDecision(false)}
    >
      <Box flexDirection="column" gap={1}>
        <ThemedText>
          Do you want to use this API key from your environment?
        </ThemedText>
        <Select<'yes' | 'no'>
          defaultValue="no"
          options={[
            { label: 'Yes, use this API key', value: 'yes' },
            { label: 'No, skip (recommended)', value: 'no' },
          ]}
          onChange={v => handleDecision(v === 'yes')}
          onCancel={() => handleDecision(false)}
        />
      </Box>
    </Dialog>
  )
}
