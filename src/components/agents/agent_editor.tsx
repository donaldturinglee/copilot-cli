import React, { useState } from 'react'
import { Box } from '../../ink/components/box.js'
import { useInput } from '../../ink/hooks/use_input.js'
import type { Tools } from '../../tool.js'
import type { AgentColorName } from '../../tools/agent_tool/agent_color_manager.js'
import type { AgentDefinition } from '../../tools/agent_tool/load_agents_dir.js'
import { launchExternalEditor } from '../../utilities/editor.js'
import { Select } from '../custom_select/select.js'
import { ThemedText } from '../design_system/themed_text.js'
import { TextInput } from '../text_input.js'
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

type EditSection =
  | 'menu'
  | 'description'
  | 'prompt'
  | 'tools'
  | 'model'
  | 'color'

/**
 * Interactive editor for modifying description, system prompt, tools, model, or color on a custom agent `.md` file.
 */
export function AgentEditor({
  agent,
  tools,
  onSaved,
  onCancel,
}: AgentEditorProps): React.ReactNode {
  const [section, setSection] = useState<EditSection>('menu')
  const [descriptionText, setDescriptionText] = useState<string>(
    agent.whenToUse,
  )
  const [promptText, setPromptText] = useState<string>(() =>
    agent.getSystemPrompt(),
  )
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

  useInput(
    (_input, key, event) => {
      if (key.escape && (section === 'description' || section === 'prompt')) {
        setSection('menu')
        event.stopImmediatePropagation()
      }
    },
    { isActive: section === 'description' || section === 'prompt' },
  )

  const persistChanges = async (
    nextTools: string[] | undefined,
    nextModel: string | undefined,
    nextColor: AgentColorName | undefined,
    nextDescription: string = descriptionText,
    nextPrompt: string = promptText,
  ) => {
    try {
      await updateAgentFile(
        agent,
        nextDescription,
        nextTools,
        nextPrompt,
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

  if (section === 'description') {
    return (
      <Box flexDirection="column" gap={1}>
        <ThemedText bold>Edit description for {agent.agentType}:</ThemedText>
        <TextInput
          value={descriptionText}
          onChange={setDescriptionText}
          onSubmit={val => {
            const clean = val.trim()
            if (!clean) {
              setError('Description cannot be empty.')
              setSection('menu')
              return
            }
            setDescriptionText(clean)
            void persistChanges(
              selectedTools,
              selectedModel,
              selectedColor,
              clean,
              promptText,
            )
          }}
        />
        <ThemedText dimColor>Enter to save · Esc to go back</ThemedText>
      </Box>
    )
  }

  if (section === 'prompt') {
    return (
      <Box flexDirection="column" gap={1}>
        <ThemedText bold>Edit system prompt for {agent.agentType}:</ThemedText>
        <TextInput
          value={promptText}
          onChange={setPromptText}
          multiline={true}
          onSubmit={val => {
            const clean = val.trim()
            if (!clean) {
              setError('System prompt cannot be empty.')
              setSection('menu')
              return
            }
            setPromptText(clean)
            void persistChanges(
              selectedTools,
              selectedModel,
              selectedColor,
              descriptionText,
              clean,
            )
          }}
        />
        <ThemedText dimColor>
          Shift+Enter newline · Enter to save · Esc to go back
        </ThemedText>
      </Box>
    )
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
          { label: 'Edit description', value: 'description' },
          { label: 'Edit system prompt', value: 'prompt' },
          { label: 'Open system prompt in $EDITOR', value: 'editor' },
          { label: 'Edit allowed tools', value: 'tools' },
          { label: 'Edit model', value: 'model' },
          { label: 'Edit color', value: 'color' },
          { label: 'Back', value: 'back' },
        ]}
        onChange={val => {
          if (val === 'back') {
            onCancel()
          } else if (val === 'editor') {
            if (!(process.stdin?.isTTY && process.stdout?.isTTY)) {
              setSection('prompt')
              return
            }
            const edited = launchExternalEditor(promptText)
            if (edited.ok && edited.text.trim()) {
              setPromptText(edited.text)
              void persistChanges(
                selectedTools,
                selectedModel,
                selectedColor,
                descriptionText,
                edited.text,
              )
            } else if (!edited.ok) {
              setError(edited.error)
            }
          } else {
            setSection(val as EditSection)
          }
        }}
        onCancel={onCancel}
      />
    </Box>
  )
}
