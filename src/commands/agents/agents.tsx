import React from 'react'
import { AgentsMenu } from '../../components/agents/agents_menu.js'
import { getTools } from '../../tools.js'
import type {
  LocalJsxCommandContext,
  LocalJsxCommandOnDone,
} from '../../types/command.js'
import { getEmptyToolPermissionContext } from '../../types/permissions.js'

/**
 * Launches the interactive `/agents` management menu.
 */
export async function call(
  onDone: LocalJsxCommandOnDone,
  context: LocalJsxCommandContext,
): Promise<React.ReactNode> {
  const getAppState = (
    context as unknown as {
      getAppState?: () => {
        toolPermissionContext: ReturnType<typeof getEmptyToolPermissionContext>
      }
    }
  ).getAppState
  const permissionContext =
    getAppState?.().toolPermissionContext ?? getEmptyToolPermissionContext()
  const tools = getTools(permissionContext)
  return <AgentsMenu tools={tools} onExit={msg => onDone(msg)} />
}
