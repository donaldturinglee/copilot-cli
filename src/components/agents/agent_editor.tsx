import React, { useState } from 'react'
import { Box } from '../../ink/components/box.js'
import type { Tools } from '../../tool.js'
import type { AgentColorName } from '../../tools/agent_tool/agent_color_manager.js'
import type { AgentDefinition } from '../../tools/agent_tool/load_agents_dir.js'
import { Select } from '../custom_select/select.js'
import { ThemedText } from '../design_system/themed_text.js'
import { updateAgentFile } from './agent_file_utils.js'
import { ColorPicker } from './color_picker.js'
import { ModelSelector } from './model_selector.js'
import { ToolSelector } from './tool_selector.js'

export interface AgentEditorProps {
  agent: AgentDefinition
  tools: Tools
  onSaved: (message: string) => void
  onCancel: () => void
}

type EditSection = 'menu' | 'tools' | 'model' | 'color'

/**
 * Interactive editor for modifying tools, model, or color on a custom agent `.md` file.
 */
export function AgentEditor({
  agent,
  tools,
  onSaved,
  onCancel,
}: AgentEditorProps): React.ReactNode {
  const [section, setSection] = useState<EditSection>('menu')
  const [selectedTools, setSelectedTools] = useState<string[] | undefined>(
    agent.tools,
  )
  const [selectedModel, setSelectedModel] = useState<string | undefined>(
    agent.model,
  )
  const [selectedColor, setSelectedColor] = useState<
    AgentColorName | undefined
  >(agent.color as AgentColorName | undefined)
  const [error, setError] = useState<string | null>(null)

  const persistChanges = async (
    nextTools: string[] | undefined,
    nextModel: string | undefined,
    nextColor: AgentColorName | undefined,
  ) => {
    try {
      await updateAgentFile(
        agent,
        agent.whenToUse,
        nextTools,
        agent.getSystemPrompt(),
        nextColor,
        nextModel,
        agent.memory,
        agent.effort,
      )
      onSaved(`Updated agent "${agent.agentType}"`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setSection('menu')
    }
  }

  if (section === 'tools') {
    return (
      <ToolSelector
        tools={tools}
        selectedTools={selectedTools}
        onSubmit={next => {
          setSelectedTools(next)
          void persistChanges(next, selectedModel, selectedColor)
        }}
        onCancel={() => setSection('menu')}
      />
    )
  }

  if (section === 'model') {
    return (
      <ModelSelector
        selectedModel={selectedModel}
        onSelect={next => {
          setSelectedModel(next)
          void persistChanges(selectedTools, next, selectedColor)
        }}
        onCancel={() => setSection('menu')}
      />
    )
  }

  if (section === 'color') {
    return (
      <ColorPicker
        selectedColor={selectedColor}
        onSelect={next => {
          setSelectedColor(next)
          void persistChanges(selectedTools, selectedModel, next)
        }}
        onCancel={() => setSection('menu')}
      />
    )
  }

  return (
    <Box flexDirection="column" gap={1}>
      <ThemedText bold>Edit agent: {agent.agentType}</ThemedText>
      {error ? <ThemedText color="error">{error}</ThemedText> : null}
      <Select
        options={[
          { label: 'Edit allowed tools', value: 'tools' },
          { label: 'Edit model', value: 'model' },
          { label: 'Edit color', value: 'color' },
          { label: 'Back', value: 'back' },
        ]}
        onChange={val => {
          if (val === 'back') {
            onCancel()
          } else {
            setSection(val as EditSection)
          }
        }}
        onCancel={onCancel}
      />
    </Box>
  )
}
