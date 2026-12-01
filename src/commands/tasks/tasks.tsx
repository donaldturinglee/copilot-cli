import React from 'react'
import { BackgroundTasksDialog } from '../../components/tasks/background_tasks_dialog.js'
import type { ToolUseContext } from '../../tool.js'
import type {
  LocalJsxCommandContext,
  LocalJsxCommandOnDone,
} from '../../types/command.js'

export async function call(
  onDone: LocalJsxCommandOnDone,
  context: ToolUseContext & LocalJsxCommandContext,
  _args: string,
): Promise<React.ReactNode> {
  return <BackgroundTasksDialog toolUseContext={context} onDone={onDone} />
}
