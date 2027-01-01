import React, { useCallback, useEffect, useState } from 'react'
import { Box } from '../../ink/components/box.js'
import { useOptionalAppStateStore } from '../../state/app_state.js'
import type { Tools } from '../../tool.js'
import {
  type ResolvedAgent,
  resolveAgentOverrides,
} from '../../tools/agent_tool/agent_display.js'
import {
  type AgentDefinition,
  clearAgentDefinitionsCache,
  getActiveAgentsFromList,
  getAgentDefinitionsWithOverrides,
  isBuiltInAgent,
  isPluginAgent,
} from '../../tools/agent_tool/load_agents_dir.js'
import { getCwd } from '../../utilities/cwd.js'
import { Select } from '../custom_select/select.js'
import { Dialog } from '../design_system/dialog.js'
import { ThemedText } from '../design_system/themed_text.js'
import { AgentDetail } from './agent_detail.js'
import { AgentEditor } from './agent_editor.js'
import { deleteAgentFromFile } from './agent_file_utils.js'
import { AgentsList } from './agents_list.js'
import { CreateAgentWizard } from './new_agent_creation/create_agent_wizard.js'
import type { ModeState } from './types.js'

export interface AgentsMenuProps {
  tools: Tools
  cwd?: string
  onExit: (message?: string) => void
}

/**
 * Root interactive `/agents` dialog supporting browsing, inspecting, creating,
 * editing, and deleting subagent definitions across all scopes.
 */
export function AgentsMenu({
  tools,
  cwd,
  onExit,
}: AgentsMenuProps): React.ReactNode {
  const optionalStore = useOptionalAppStateStore()
  const [modeState, setModeState] = useState<ModeState>({
    mode: 'list-agents',
    source: 'all',
  })
  const [resolvedAgents, setResolvedAgents] = useState<ResolvedAgent[]>([])
  const [statusMessage, setStatusMessage] = useState<string | null>(null)

  const reloadAgents = useCallback(async () => {
    clearAgentDefinitionsCache()
    const targetCwd = cwd ?? getCwd()
    const { allAgents } = await getAgentDefinitionsWithOverrides(targetCwd)
    const active = getActiveAgentsFromList(allAgents)
    const resolved = resolveAgentOverrides(allAgents, active)
    setResolvedAgents(resolved)
    optionalStore?.setState(prev => ({
      ...prev,
      agentDefinitions: {
        allAgents,
        activeAgents: active,
      },
    }))
    return resolved
  }, [cwd, optionalStore])

  useEffect(() => {
    void reloadAgents()
  }, [reloadAgents])

  const renderContent = (): React.ReactNode => {
    switch (modeState.mode) {
      case 'main-menu':
      case 'list-agents':
        return (
          <AgentsList
            source={modeState.mode === 'list-agents' ? modeState.source : 'all'}
            agents={resolvedAgents}
            onSelectAgent={(agent: AgentDefinition) =>
              setModeState({
                mode: 'agent-menu',
                agent,
                previousMode: modeState,
              })
            }
            onCreateNew={() => setModeState({ mode: 'create-agent' })}
            onBack={() => onExit(statusMessage ?? undefined)}
          />
        )

      case 'agent-menu': {
        const { agent, previousMode } = modeState
        const editable =
          !isBuiltInAgent(agent) &&
          !isPluginAgent(agent) &&
          agent.source !== 'flagSettings' &&
          agent.source !== 'policySettings'

        const options = [
          { label: 'View details', value: 'view' },
          ...(editable
            ? [
                { label: 'Edit agent', value: 'edit' },
                { label: 'Delete agent', value: 'delete' },
              ]
            : []),
          { label: 'Back', value: 'back' },
        ]
        return (
          <Box flexDirection="column" gap={1}>
            <ThemedText bold>{agent.agentType}</ThemedText>
            <Select
              options={options}
              onChange={val => {
                if (val === 'view') {
                  setModeState({
                    mode: 'view-agent',
                    agent,
                    previousMode: modeState,
                  })
                } else if (val === 'edit') {
                  setModeState({
                    mode: 'edit-agent',
                    agent,
                    previousMode,
                  })
                } else if (val === 'delete') {
                  setModeState({
                    mode: 'delete-confirm',
                    agent,
                    previousMode,
                  })
                } else {
                  setModeState(previousMode)
                }
              }}
              onCancel={() => setModeState(previousMode)}
            />
          </Box>
        )
      }

      case 'view-agent':
        return (
          <AgentDetail
            agent={modeState.agent}
            tools={tools}
            onBack={() => setModeState(modeState.previousMode)}
          />
        )

      case 'create-agent':
        return (
          <CreateAgentWizard
            tools={tools}
            existingAgents={resolvedAgents}
            onCreated={msg => {
              setStatusMessage(msg)
              void reloadAgents().then(() =>
                setModeState({ mode: 'list-agents', source: 'all' }),
              )
            }}
            onCancel={() =>
              setModeState({ mode: 'list-agents', source: 'all' })
            }
          />
        )

      case 'edit-agent':
        return (
          <AgentEditor
            agent={modeState.agent}
            tools={tools}
            onSaved={msg => {
              setStatusMessage(msg)
              void reloadAgents().then(freshList => {
                const prevMode = modeState.previousMode
                if (prevMode.mode === 'agent-menu') {
                  const updatedAgent =
                    freshList.find(
                      a =>
                        a.agentType === prevMode.agent.agentType &&
                        a.source === prevMode.agent.source,
                    ) ?? prevMode.agent
                  setModeState({
                    ...prevMode,
                    agent: updatedAgent,
                  })
                } else {
                  setModeState(prevMode)
                }
              })
            }}
            onCancel={() => setModeState(modeState.previousMode)}
          />
        )

      case 'delete-confirm': {
        const { agent, previousMode } = modeState
        return (
          <Box flexDirection="column" gap={1}>
            <ThemedText bold color="error">
              Delete agent "{agent.agentType}"?
            </ThemedText>
            <Select
              options={[
                { label: 'Cancel', value: 'cancel' },
                { label: 'Confirm delete', value: 'confirm' },
              ]}
              onChange={val => {
                if (val === 'confirm') {
                  void deleteAgentFromFile(agent).then(() => {
                    setStatusMessage(`Deleted agent "${agent.agentType}"`)
                    return reloadAgents()
                  }).then(() => setModeState(previousMode))
                } else {
                  setModeState(previousMode)
                }
              }}
              onCancel={() => setModeState(previousMode)}
            />
          </Box>
        )
      }
    }
  }

  const isRootList =
    modeState.mode === 'list-agents' || modeState.mode === 'main-menu'

  return (
    <Dialog
      title="Agents"
      isCancelActive={isRootList}
      hideInputGuide={modeState.mode === 'create-agent'}
      onCancel={() => onExit(statusMessage ?? undefined)}
    >
      <Box flexDirection="column" gap={1}>
        {statusMessage ? (
          <ThemedText color="success">{statusMessage}</ThemedText>
        ) : null}
        {renderContent()}
      </Box>
    </Dialog>
  )
}
