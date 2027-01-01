import React, { useEffect, useState } from 'react'
import { Box } from '../../../ink/components/box.js'
import type { Tools } from '../../../tool.js'
import type { AgentMemoryScope } from '../../../tools/agent_tool/agent_memory.js'
import type { AgentDefinition } from '../../../tools/agent_tool/load_agents_dir.js'
import type { SettingSource } from '../../../utilities/settings/constants.js'
import { Select } from '../../custom_select/select.js'
import { ThemedText } from '../../design_system/themed_text.js'
import { TextInput } from '../../text_input.js'
import { useWizard } from '../../wizard/use_wizard.js'
import { ColorPicker } from '../color_picker.js'
import { generateAgent } from '../generate_agent.js'
import { ModelSelector } from '../model_selector.js'
import { ToolSelector } from '../tool_selector.js'
import { validateAgentType } from '../validate_agent.js'
import type { AgentWizardData } from './types.js'

/**
 * Step 1: Choose storage scope (`projectSettings` `.copilot/agents/` vs `userSettings` `~/.copilot/agents/`).
 */
export function ChooseLocationStep(): React.ReactNode {
  const { updateWizardData, goNext, cancel } = useWizard<AgentWizardData>()
  return (
    <Box flexDirection="column" gap={1}>
      <ThemedText bold>Choose where to save the new agent</ThemedText>
      <Select
        options={[
          {
            label: 'Project (.copilot/agents/)',
            value: 'projectSettings',
            description: 'Shared with repository collaborators',
          },
          {
            label: 'Personal (~/.copilot/agents/)',
            value: 'userSettings',
            description: 'Available across all your projects',
          },
        ]}
        onChange={val => {
          updateWizardData({ location: val as SettingSource })
          goNext()
        }}
        onCancel={cancel}
      />
    </Box>
  )
}

/**
 * Step 2: Choose creation method (AI-assisted generation vs manual configuration).
 */
export function CreationMethodStep(): React.ReactNode {
  const { updateWizardData, goNext, goBack } = useWizard<AgentWizardData>()
  return (
    <Box flexDirection="column" gap={1}>
      <ThemedText bold>How would you like to create the agent?</ThemedText>
      <Select
        options={[
          {
            label: 'Generate with Copilot (recommended)',
            value: 'generate',
            description: 'Describe what the agent should do and generate its prompt',
          },
          {
            label: 'Manual configuration',
            value: 'manual',
            description: 'Enter identifier, description, and system prompt manually',
          },
        ]}
        onChange={val => {
          updateWizardData({ method: val as 'generate' | 'manual' })
          goNext()
        }}
        onCancel={goBack}
      />
    </Box>
  )
}

/**
 * Step 3: Prompt or manual metadata entry (`agentType`, `whenToUse`, `systemPrompt`).
 */
export function AgentPromptAndIdentityStep({
  existingAgents,
  model,
}: {
  existingAgents: readonly AgentDefinition[]
  model: string
}): React.ReactNode {
  const {
    wizardData,
    updateWizardData,
    goNext,
    registerEscapeInterceptor,
  } = useWizard<AgentWizardData>()
  const [textValue, setTextValue] = useState<string>(
    wizardData.method === 'generate'
      ? (wizardData.generationPrompt ?? '')
      : (wizardData.agentType ?? ''),
  )
  const [subStep, setSubStep] = useState<'type' | 'desc' | 'prompt'>('type')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (wizardData.method !== 'manual' || subStep === 'type') {
      return
    }
    return registerEscapeInterceptor?.(() => {
      setError(null)
      if (subStep === 'prompt') {
        updateWizardData({ systemPrompt: textValue })
        setTextValue(wizardData.whenToUse ?? '')
        setSubStep('desc')
        return true
      }
      if (subStep === 'desc') {
        updateWizardData({ whenToUse: textValue })
        setTextValue(wizardData.agentType ?? '')
        setSubStep('type')
        return true
      }
      return false
    })
  }, [
    registerEscapeInterceptor,
    subStep,
    textValue,
    updateWizardData,
    wizardData.agentType,
    wizardData.method,
    wizardData.whenToUse,
  ])

  if (wizardData.method === 'generate') {
    return (
      <Box flexDirection="column" gap={1}>
        <ThemedText bold>
          Describe what this agent should specialize in:
        </ThemedText>
        {error ? <ThemedText color="error">{error}</ThemedText> : null}
        {wizardData.isGenerating ? (
          <ThemedText dimColor>Generating agent specification…</ThemedText>
        ) : (
          <TextInput
            value={textValue}
            onChange={setTextValue}
            placeholder="e.g. Review pull requests for security vulnerabilities"
            onSubmit={val => {
              const trimmed = val.trim()
              if (trimmed.length < 5) {
                setError('Please enter at least 5 characters.')
                return
              }
              setError(null)
              updateWizardData({
                generationPrompt: trimmed,
                isGenerating: true,
              })
              const ac = new AbortController()
              void generateAgent(
                trimmed,
                model,
                existingAgents.map(a => a.agentType),
                ac.signal,
              )
                .then(generated => {
                  updateWizardData({
                    isGenerating: false,
                    wasGenerated: true,
                    generatedAgent: generated,
                    agentType: generated.identifier,
                    whenToUse: generated.whenToUse,
                    systemPrompt: generated.systemPrompt,
                  })
                  goNext()
                })
                .catch(err => {
                  updateWizardData({ isGenerating: false })
                  setError(err instanceof Error ? err.message : String(err))
                })
            }}
          />
        )}
      </Box>
    )
  }

  if (subStep === 'type') {
    return (
      <Box flexDirection="column" gap={1}>
        <ThemedText bold>Agent identifier (lowercase-hyphenated):</ThemedText>
        {error ? <ThemedText color="error">{error}</ThemedText> : null}
        <TextInput
          value={textValue}
          onChange={setTextValue}
          placeholder="code-reviewer"
          onSubmit={val => {
            const trimmed = val.trim()
            const err = validateAgentType(trimmed)
            if (err) {
              setError(err)
              return
            }
            setError(null)
            updateWizardData({ agentType: trimmed })
            setTextValue(wizardData.whenToUse ?? '')
            setSubStep('desc')
          }}
        />
      </Box>
    )
  }

  if (subStep === 'desc') {
    return (
      <Box flexDirection="column" gap={1}>
        <ThemedText bold>When should Copilot invoke this agent?</ThemedText>
        {error ? <ThemedText color="error">{error}</ThemedText> : null}
        <TextInput
          value={textValue}
          onChange={setTextValue}
          placeholder="Use this agent when reviewing TypeScript changes…"
          onSubmit={val => {
            const trimmed = val.trim()
            if (trimmed.length < 5) {
              setError('Description is required.')
              return
            }
            setError(null)
            updateWizardData({ whenToUse: trimmed })
            setTextValue(wizardData.systemPrompt ?? '')
            setSubStep('prompt')
          }}
        />
      </Box>
    )
  }

  return (
    <Box flexDirection="column" gap={1}>
      <ThemedText bold>System prompt instructions:</ThemedText>
      {error ? <ThemedText color="error">{error}</ThemedText> : null}
      <TextInput
        value={textValue}
        onChange={setTextValue}
        placeholder="You are an expert code reviewer. Focus on correctness…"
        onSubmit={val => {
          const trimmed = val.trim()
          if (trimmed.length < 20) {
            setError('System prompt must be at least 20 characters.')
            return
          }
          setError(null)
          updateWizardData({ systemPrompt: trimmed })
          goNext()
        }}
      />
    </Box>
  )
}

/**
 * Step 4: Tool allowlist selection.
 */
export function SelectToolsStep({ tools }: { tools: Tools }): React.ReactNode {
  const { wizardData, updateWizardData, goNext, goBack } =
    useWizard<AgentWizardData>()
  return (
    <ToolSelector
      tools={tools}
      selectedTools={wizardData.selectedTools}
      onSubmit={chosen => {
        updateWizardData({ selectedTools: chosen })
        goNext()
      }}
      onCancel={goBack}
    />
  )
}

/**
 * Step 5: Model selection.
 */
export function SelectModelStep(): React.ReactNode {
  const { wizardData, updateWizardData, goNext, goBack } =
    useWizard<AgentWizardData>()
  return (
    <ModelSelector
      selectedModel={wizardData.selectedModel}
      onSelect={chosen => {
        updateWizardData({ selectedModel: chosen })
        goNext()
      }}
      onCancel={goBack}
    />
  )
}

/**
 * Step 6: Color and optional persistent memory scope selection.
 */
export function SelectColorAndMemoryStep({
  onComplete,
}: {
  onComplete: (data: AgentWizardData) => void
}): React.ReactNode {
  const {
    wizardData,
    updateWizardData,
    goBack,
    registerEscapeInterceptor,
  } = useWizard<AgentWizardData>()
  const [stage, setStage] = useState<'color' | 'memory'>('color')

  useEffect(() => {
    if (stage !== 'memory') return
    return registerEscapeInterceptor?.(() => {
      setStage('color')
      return true
    })
  }, [registerEscapeInterceptor, stage])

  if (stage === 'color') {
    return (
      <ColorPicker
        selectedColor={wizardData.selectedColor}
        onSelect={color => {
          updateWizardData({ selectedColor: color })
          setStage('memory')
        }}
        onCancel={goBack}
      />
    )
  }

  return (
    <Box flexDirection="column" gap={1}>
      <ThemedText bold>Agent persistent memory scope</ThemedText>
      <Select
        options={[
          { label: 'None (stateless across sessions)', value: '__none__' },
          {
            label: 'Project (.copilot/agent-memory/)',
            value: 'project',
          },
          {
            label: 'User (~/.copilot/agent-memory/)',
            value: 'user',
          },
          {
            label: 'Local (.copilot/agent-memory-local/)',
            value: 'local',
          },
        ]}
        onChange={val => {
          const memory =
            val === '__none__' ? undefined : (val as AgentMemoryScope)
          const finalData: AgentWizardData = {
            location: wizardData.location ?? null,
            method: wizardData.method ?? null,
            generationPrompt: wizardData.generationPrompt ?? '',
            isGenerating: Boolean(wizardData.isGenerating),
            agentType: wizardData.agentType ?? '',
            systemPrompt: wizardData.systemPrompt ?? '',
            whenToUse: wizardData.whenToUse ?? '',
            selectedTools: wizardData.selectedTools,
            selectedModel: wizardData.selectedModel,
            selectedColor: wizardData.selectedColor,
            selectedMemory: memory,
          }
          updateWizardData({ selectedMemory: memory })
          onComplete(finalData)
        }}
        onCancel={() => setStage('color')}
      />
    </Box>
  )
}
