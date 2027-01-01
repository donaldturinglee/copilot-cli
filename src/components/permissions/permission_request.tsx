import React from 'react'
import { parseSedCommand } from '../../tools/bash_tool/sed_edit_parser.js'
import { AskUserQuestionDialog } from './ask_user_question_dialog.js'
import { BashPermissionDialog } from './bash_permission_dialog.js'
import { ComputerUseApprovalDialog } from './computer_use_approval_dialog.js'
import { FallbackPermissionDialog } from './fallback_permission_dialog.js'
import { FileEditPermissionDialog } from './file_edit_permission_dialog.js'
import { FileWritePermissionDialog } from './file_write_permission_dialog.js'
import { FilesystemPermissionDialog } from './filesystem_permission_dialog.js'
import { NotebookEditPermissionDialog } from './notebook_edit_permission_dialog.js'
import {
  EnterPlanModePermissionDialog,
  PlanPermissionDialog,
} from './plan_permission_dialog.js'
import { PowerShellPermissionDialog } from './powershell_permission_dialog.js'
import { SedEditPermissionDialog } from './sed_edit_permission_dialog.js'
import { SkillPermissionDialog } from './skill_permission_dialog.js'
import type { PermissionDialogProps } from './types.js'
import { WebFetchPermissionDialog } from './webfetch_permission_dialog.js'

/**
 * Dispatcher rendering the tool-specific interactive permission approval dialog
 * directly inside the REPL overlay/bottom slot.
 */
export function PermissionRequest(props: PermissionDialogProps): React.ReactNode {
  const { toolName } = props.request
  switch (toolName) {
    case 'Skill':
      return <SkillPermissionDialog {...props} />
    case 'Bash': {
      const cmd =
        typeof props.request.input.command === 'string'
          ? props.request.input.command.trim()
          : ''
      if (cmd.startsWith('sed ') || cmd === 'sed') {
        const parsedSed = parseSedCommand(cmd)
        if (parsedSed.valid && parsedSed.inPlace) {
          return <SedEditPermissionDialog {...props} />
        }
      }
      return <BashPermissionDialog {...props} />
    }
    case 'PowerShell':
      return <PowerShellPermissionDialog {...props} />
    case 'Edit':
    case 'FileEdit':
      return <FileEditPermissionDialog {...props} />
    case 'Write':
    case 'FileWrite':
      return <FileWritePermissionDialog {...props} />
    case 'NotebookEdit':
      return <NotebookEditPermissionDialog {...props} />
    case 'WebFetch':
      return <WebFetchPermissionDialog {...props} />
    case 'Read':
    case 'FileRead':
    case 'Glob':
    case 'Grep':
    case 'LS':
      return <FilesystemPermissionDialog {...props} />
    case 'EnterPlanMode':
      return <EnterPlanModePermissionDialog {...props} />
    case 'ExitPlanMode':
      return <PlanPermissionDialog {...props} />
    case 'AskUserQuestion':
      return <AskUserQuestionDialog {...props} />
    case 'ComputerUse':
    case 'computer':
      return <ComputerUseApprovalDialog {...props} />
    default:
      if (toolName.startsWith('mcp__computer-use__') || toolName.startsWith('mcp__computer_use__')) {
        return <ComputerUseApprovalDialog {...props} />
      }
      return <FallbackPermissionDialog {...props} />
  }
}
