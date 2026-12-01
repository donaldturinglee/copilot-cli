import React, { useState } from 'react'
import { Box } from '../../../ink/components/box.js'
import type { Tools } from '../../../tool.js'
import type { AgentDefinition } from '../../../tools/agent_tool/load_agents_dir.js'
import { ThemedText } from '../../design_system/themed_text.js'
import { WizardProvider } from '../../wizard/wizard_provider.js'
import { saveAgentToFile } from '../agent_file_utils.js'
import type { AgentWizardData } from './types.js'
import {
  AgentPromptAndIdentityStep,
  ChooseLocationStep,
  CreationMethodStep,
  SelectColorAndMemoryStep,
  SelectModelStep,
  SelectToolsStep,
} from './wizard_steps.js'

export interface CreateAgentWizardProps {
  tools: Tools
  existingAgents: readonly AgentDefinition[]
  defaultModel?: string
  onCreated: (message: string) => void
  onCancel: () => void
}

const INITIAL_WIZARD_DATA: AgentWizardData = {
  location: null,
  method: null,
  generationPrompt: '',
  isGenerating: false,
  agentType: '',
  systemPrompt: '',
  whenToUse: '',
  selectedTools: undefined,
  selectedModel: undefined,
}

/**
 * Multi-step subagent creation wizard writing `.copilot/agents/<name>.md` or
 * `~/.copilot/agents/<name>.md`.
 */
export function CreateAgentWizard({
  tools,
  existingAgents,
  defaultModel = 'sonnet',
  onCreated,
  onCancel,
}: CreateAgentWizardProps): React.ReactNode {
  const [saveError, setSaveError] = useState<string | null>(null)

  const handleFinish = (data: AgentWizardData) => {
    if (!data.location || !data.agentType) {
      setSaveError('Missing agent location or identifier.')
      return
    }
    void saveAgentToFile(
      data.location,
      data.agentType,
      data.whenToUse,
      data.selectedTools,
      data.systemPrompt,
      true,
      data.selectedColor,
      data.selectedModel,
      data.selectedMemory,
    )
      .then(() => {
        onCreated(`Created agent "${data.agentType}"`)
      })
      .catch(err => {
        setSaveError(err instanceof Error ? err.message : String(err))
      })
  }

  const steps = [
    ChooseLocationStep,
    CreationMethodStep,
    () => (
      <AgentPromptAndIdentityStep
        existingAgents={existingAgents}
        model={defaultModel}
      />
    ),
    () => <SelectToolsStep tools={tools} />,
    SelectModelStep,
    () => <SelectColorAndMemoryStep onComplete={handleFinish} />,
  ]

  return (
    <Box flexDirection="column" gap={1}>
      {saveError ? <ThemedText color="error">{saveError}</ThemedText> : null}
      <WizardProvider
        steps={steps}
        initialData={INITIAL_WIZARD_DATA}
        onComplete={() => {}}
        onCancel={onCancel}
      />
    </Box>
  )
}
