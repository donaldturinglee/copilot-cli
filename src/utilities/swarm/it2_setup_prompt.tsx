/**
 * Interactive wizard (`It2SetupPrompt`) for installing/enabling `it2` Python CLI
 * inside iTerm2 or falling back to `tmux`.
 */

import React, { useState } from 'react'
import { Select } from '../../components/custom_select/index.js'
import { Dialog } from '../../components/design_system/dialog.js'
import { Spinner } from '../../components/spinner.js'
import { Box, Text } from '../../ink.js'
import {
  getPythonApiInstructions,
  installIt2,
  markIt2SetupComplete,
  setPreferTmuxOverIterm2,
  verifyIt2Setup,
} from './backends/it2_setup.js'

export type It2SetupOutcome = 'configured' | 'use-tmux' | 'cancelled'

export type It2SetupPromptProps = {
  hasTmuxFallback?: boolean
  onComplete: (outcome: It2SetupOutcome) => void
}

type SetupStep =
  | 'choose'
  | 'installing'
  | 'enable_python_api'
  | 'verifying'
  | 'error'

export function It2SetupPrompt({
  hasTmuxFallback = false,
  onComplete,
}: It2SetupPromptProps): React.ReactNode {
  const [step, setStep] = useState<SetupStep>('choose')
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  async function handleRunInstall(): Promise<void> {
    setStep('installing')
    const installRes = await installIt2()
    if (!installRes.success) {
      setErrorMessage(installRes.error ?? 'Failed to install it2 CLI.')
      setStep('error')
      return
    }
    await handleVerify()
  }

  async function handleVerify(): Promise<void> {
    setStep('verifying')
    const verifyRes = await verifyIt2Setup()
    if (verifyRes.success) {
      markIt2SetupComplete()
      onComplete('configured')
      return
    }

    if (verifyRes.reason === 'api_disabled') {
      setStep('enable_python_api')
      return
    }

    setErrorMessage(verifyRes.error ?? 'Failed to verify it2 CLI setup.')
    setStep('error')
  }

  function handleCancel(): void {
    onComplete('cancelled')
  }

  const initialOptions = [
    {
      value: 'install',
      label: 'Install and configure `it2` for native iTerm2 split panes',
      description: 'Uses uv / pipx / pip to install the iTerm2 CLI',
    },
    ...(hasTmuxFallback
      ? [
          {
            value: 'use_tmux',
            label: 'Use tmux instead',
            description: 'Spawns teammates in a separate tmux swarm session',
          },
        ]
      : []),
    {
      value: 'cancel',
      label: 'Cancel',
    },
  ]

  return (
    <Dialog
      title="iTerm2 Split Pane Setup"
      subtitle="Native iTerm2 teammate panes require the `it2` CLI and Python API"
      onCancel={handleCancel}
    >
      {step === 'choose' && (
        <Select
          options={initialOptions}
          onChange={choice => {
            if (choice === 'install') {
              void handleRunInstall()
            } else if (choice === 'use_tmux') {
              setPreferTmuxOverIterm2(true)
              onComplete('use-tmux')
            } else {
              handleCancel()
            }
          }}
          onCancel={handleCancel}
        />
      )}

      {step === 'installing' && (
        <Box flexDirection="row" gap={1}>
          <Spinner />
          <Text>Installing `it2` CLI...</Text>
        </Box>
      )}

      {step === 'verifying' && (
        <Box flexDirection="row" gap={1}>
          <Spinner />
          <Text>Verifying iTerm2 Python API connection...</Text>
        </Box>
      )}

      {step === 'enable_python_api' && (
        <Box flexDirection="column" gap={1}>
          <Text>Enable the iTerm2 Python API to allow split pane control:</Text>
          <Box flexDirection="column" paddingLeft={2}>
            {getPythonApiInstructions().map((instruction, idx) => (
              <Text key={instruction}>
                {idx + 1}. {instruction}
              </Text>
            ))}
          </Box>
          <Select
            options={[
              { value: 'retry', label: 'I enabled it — verify again' },
              ...(hasTmuxFallback
                ? [{ value: 'use_tmux', label: 'Use tmux instead' }]
                : []),
              { value: 'cancel', label: 'Cancel' },
            ]}
            onChange={choice => {
              if (choice === 'retry') {
                void handleVerify()
              } else if (choice === 'use_tmux') {
                setPreferTmuxOverIterm2(true)
                onComplete('use-tmux')
              } else {
                handleCancel()
              }
            }}
            onCancel={handleCancel}
          />
        </Box>
      )}

      {step === 'error' && (
        <Box flexDirection="column" gap={1}>
          <Text color="error">Setup failed: {errorMessage}</Text>
          <Select
            options={[
              { value: 'retry', label: 'Retry setup' },
              ...(hasTmuxFallback
                ? [{ value: 'use_tmux', label: 'Use tmux instead' }]
                : []),
              { value: 'cancel', label: 'Cancel' },
            ]}
            onChange={choice => {
              if (choice === 'retry') {
                void handleRunInstall()
              } else if (choice === 'use_tmux') {
                setPreferTmuxOverIterm2(true)
                onComplete('use-tmux')
              } else {
                handleCancel()
              }
            }}
            onCancel={handleCancel}
          />
        </Box>
      )}
    </Dialog>
  )
}
