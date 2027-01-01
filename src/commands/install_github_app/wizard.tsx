import React, { useEffect, useState } from 'react'
import { Select } from '../../components/custom_select/select.js'
import { Dialog } from '../../components/design_system/dialog.js'
import { ThemedText } from '../../components/design_system/themed_text.js'
import {
  GITHUB_ACTION_WORKFLOW_PATH,
  GITHUB_API_KEY_SECRET_NAME,
  GITHUB_APP_INSTALL_URL,
} from '../../constants/github_app.js'
import { Box } from '../../ink/components/box.js'
import { getCwd } from '../../utilities/cwd.js'
import {
  inspectGithubAppPrerequisites,
  scaffoldGithubActionWorkflow,
} from './index.js'
import type {
  GithubActionWorkflowType,
  GithubAppPrerequisites,
} from './types.js'

export type GithubAppSetupWizardProps = {
  cwd?: string
  initialPrerequisites?: GithubAppPrerequisites
  defaultRepo?: string
  defaultWorkflowType?: GithubActionWorkflowType
  defaultSecretName?: string
  defaultRuntime?: 'bun' | 'node'
  defaultProvider?: string
  defaultModel?: string
  onWriteWorkflow?: (opts: {
    repo?: string
    workflowType: GithubActionWorkflowType
    secretName: string
    nodeOrBun: 'bun' | 'node'
    provider?: string
    model?: string
  }) => Promise<string> | string
  onDone: (summary: string) => void
  onCancel: () => void
}

type WizardPhase = 'select_workflow' | 'select_runtime' | 'confirm_write'

export function GithubAppSetupWizard({
  cwd,
  initialPrerequisites,
  defaultRepo,
  defaultWorkflowType = 'full',
  defaultSecretName = GITHUB_API_KEY_SECRET_NAME,
  defaultRuntime = 'bun',
  defaultProvider,
  defaultModel,
  onWriteWorkflow,
  onDone,
  onCancel,
}: GithubAppSetupWizardProps): React.ReactNode {
  const effectiveCwd = cwd ?? getCwd()
  const [prereqs, setPrereqs] = useState<GithubAppPrerequisites | null>(
    initialPrerequisites ?? null,
  )
  const [phase, setPhase] = useState<WizardPhase>('select_workflow')
  const [workflowType, setWorkflowType] =
    useState<GithubActionWorkflowType>(defaultWorkflowType)
  const [runtime, setRuntime] = useState<'bun' | 'node'>(defaultRuntime)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (initialPrerequisites) return
    let cancelled = false
    void inspectGithubAppPrerequisites(effectiveCwd).then(res => {
      if (!cancelled) {
        setPrereqs(res)
      }
    })
    return () => {
      cancelled = true
    }
  }, [effectiveCwd, initialPrerequisites])

  const repoLabel = defaultRepo ?? prereqs?.gitRepo ?? '(local workspace)'

  const handleConfirmWrite = async (action: string) => {
    if (action === 'cancel') {
      onCancel()
      return
    }
    try {
      const writtenPath = onWriteWorkflow
        ? await onWriteWorkflow({
            repo: defaultRepo ?? prereqs?.gitRepo ?? undefined,
            workflowType,
            secretName: defaultSecretName,
            nodeOrBun: runtime,
            provider: defaultProvider,
            model: defaultModel,
          })
        : await scaffoldGithubActionWorkflow(effectiveCwd, {
            workflowType,
            secretName: defaultSecretName,
            nodeOrBun: runtime,
            provider: defaultProvider as never,
            model: defaultModel,
          })
      onDone(
        `Configured GitHub Actions (${workflowType}, ${runtime}, secret ${defaultSecretName}) at ${writtenPath}`,
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <Dialog
      title="GitHub App & Actions Setup (/install-github-app)"
      subtitle="Configure automated PR reviews and @mention workflows"
      width={78}
      overlayId="github-app-wizard"
      isCancelActive={phase === 'select_workflow'}
      onCancel={onCancel}
    >
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="column">
          <ThemedText bold>Prerequisites Check</ThemedText>
          <ThemedText>
            Repository: {repoLabel} · gh CLI:{' '}
            {prereqs
              ? prereqs.ghInstalled
                ? prereqs.ghAuthenticated
                  ? 'installed & authenticated'
                  : 'installed (unauthenticated)'
                : 'not detected'
              : 'checking…'}
          </ThemedText>
          <ThemedText dimColor>
            Install URL: {GITHUB_APP_INSTALL_URL} · Target:{' '}
            {GITHUB_ACTION_WORKFLOW_PATH}
          </ThemedText>
          {prereqs && prereqs.existingWorkflows.length > 0 ? (
            <ThemedText dimColor>
              Existing workflows: {prereqs.existingWorkflows.join(', ')}
            </ThemedText>
          ) : null}
        </Box>

        {phase === 'select_workflow' ? (
          <Box flexDirection="column">
            <ThemedText bold>Step 1/3: Select Workflow Trigger Mode</ThemedText>
            <Select
              defaultValue={workflowType}
              options={[
                {
                  label: 'Full (PR Reviews + @mentions)',
                  value: 'full',
                  description:
                    'Runs on opened/updated PRs and @mentions in issues & comments',
                },
                {
                  label: 'PR Review Only',
                  value: 'review',
                  description: 'Runs automated code review on pull requests',
                },
                {
                  label: 'Mention Only',
                  value: 'mention',
                  description:
                    'Responds only when explicitly @mentioned in comments or issues',
                },
              ]}
              onChange={val => {
                setWorkflowType(val as GithubActionWorkflowType)
                setPhase('select_runtime')
              }}
              onCancel={onCancel}
            />
          </Box>
        ) : null}

        {phase === 'select_runtime' ? (
          <Box flexDirection="column">
            <ThemedText bold>
              Step 2/3: Select Actions Runtime (Mode: {workflowType})
            </ThemedText>
            <Select
              defaultValue={runtime}
              options={[
                {
                  label: 'Bun (oven-sh/setup-bun@v2)',
                  value: 'bun',
                  description: 'Fast startup with Bun runtime',
                },
                {
                  label: 'Node.js (actions/setup-node@v4)',
                  value: 'node',
                  description: 'Standard Node.js 20 LTS setup',
                },
              ]}
              onChange={val => {
                setRuntime(val as 'bun' | 'node')
                setPhase('confirm_write')
              }}
              onCancel={() => setPhase('select_workflow')}
            />
          </Box>
        ) : null}

        {phase === 'confirm_write' ? (
          <Box flexDirection="column">
            <ThemedText bold>
              Step 3/3: Write {GITHUB_ACTION_WORKFLOW_PATH} (secret:{' '}
              {defaultSecretName})
            </ThemedText>
            <Select
              defaultValue="write"
              options={[
                {
                  label: `Write workflow (${workflowType} / ${runtime})`,
                  value: 'write',
                  description: `Creates ${GITHUB_ACTION_WORKFLOW_PATH}`,
                },
                {
                  label: 'Back',
                  value: 'back',
                  description: 'Return to runtime selection',
                },
                {
                  label: 'Cancel',
                  value: 'cancel',
                  description: 'Exit without writing files',
                },
              ]}
              onChange={val => {
                if (val === 'back') {
                  setPhase('select_runtime')
                  return
                }
                void handleConfirmWrite(val)
              }}
              onCancel={() => setPhase('select_runtime')}
            />
          </Box>
        ) : null}

        {error ? <ThemedText color="error">{error}</ThemedText> : null}
      </Box>
    </Dialog>
  )
}
