import { execFileSync } from 'child_process'
import React, { useMemo } from 'react'
import { Box } from '../ink/components/box.js'
import { gitExe } from '../utilities/git.js'
import { Select } from './custom_select/select.js'
import { Dialog } from './design_system/dialog.js'
import { ThemedText } from './design_system/themed_text.js'

export type WorktreeDirtyState = {
  hasUncommittedChanges: boolean
  changedFileCount: number
  branchName?: string
}

export type WorktreeExitAction = 'keep' | 'remove' | 'cancel'

/**
 * Synchronously inspects a Git worktree directory for uncommitted files
 * (staged, unstaged, or untracked) and resolves its current branch name.
 */
export function inspectWorktreeDirtyState(
  worktreePath: string,
): WorktreeDirtyState {
  let changedFileCount = 0
  let branchName: string | undefined

  try {
    const statusRaw = execFileSync(
      gitExe(),
      ['--no-optional-locks', 'status', '--porcelain'],
      {
        cwd: worktreePath,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    )
    changedFileCount = statusRaw
      .split(/\r?\n/)
      .filter(line => line.trim().length > 0).length
  } catch {
    return {
      hasUncommittedChanges: false,
      changedFileCount: 0,
    }
  }

  try {
    const branchRaw = execFileSync(
      gitExe(),
      ['--no-optional-locks', 'rev-parse', '--abbrev-ref', 'HEAD'],
      {
        cwd: worktreePath,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    ).trim()
    if (branchRaw && branchRaw !== 'HEAD') {
      branchName = branchRaw
    }
  } catch {
    // Ignore detached HEAD / unborn branch errors
  }

  return {
    hasUncommittedChanges: changedFileCount > 0,
    changedFileCount,
    ...(branchName ? { branchName } : {}),
  }
}

export type WorktreeExitDialogProps = {
  worktreePath: string
  dirtyState?: WorktreeDirtyState
  onDecision: (action: WorktreeExitAction) => void
}

export function WorktreeExitDialog({
  worktreePath,
  dirtyState: propDirtyState,
  onDecision,
}: WorktreeExitDialogProps): React.ReactNode {
  const dirtyState = useMemo(
    () => propDirtyState ?? inspectWorktreeDirtyState(worktreePath),
    [propDirtyState, worktreePath],
  )

  const { hasUncommittedChanges, changedFileCount, branchName } = dirtyState
  const branchSuffix = branchName ? ` on branch "${branchName}"` : ''

  const options = useMemo(
    () =>
      [
        {
          label: 'Keep worktree',
          value: 'keep' as const,
          description: `Preserve worktree files and branch at ${worktreePath}`,
        },
        {
          label: hasUncommittedChanges
            ? 'Remove worktree (discard uncommitted changes)'
            : 'Remove worktree',
          value: 'remove' as const,
          description: hasUncommittedChanges
            ? `Permanently discard ${changedFileCount} uncommitted ${changedFileCount === 1 ? 'file' : 'files'} and delete worktree`
            : 'Clean up worktree directory and branch',
        },
        {
          label: 'Cancel',
          value: 'cancel' as const,
          description: 'Remain in the active worktree session',
        },
      ] as const,
    [changedFileCount, hasUncommittedChanges, worktreePath],
  )

  return (
    <Dialog
      title="Exit Git Worktree Session"
      subtitle={`Worktree: ${worktreePath}${branchSuffix}`}
      borderColor={hasUncommittedChanges ? 'warning' : 'permission'}
      width={78}
      overlayId="worktree-exit-dialog"
      onCancel={() => onDecision('cancel')}
    >
      <Box flexDirection="column" gap={1}>
        {hasUncommittedChanges ? (
          <ThemedText color="warning" bold>
            Warning: {changedFileCount} uncommitted{' '}
            {changedFileCount === 1 ? 'change' : 'changes'} detected
            {branchSuffix}. Removing this worktree will permanently discard them.
          </ThemedText>
        ) : (
          <ThemedText dimColor>
            Worktree is clean (no uncommitted changes).
          </ThemedText>
        )}

        <Select<WorktreeExitAction>
          options={options}
          defaultValue="keep"
          onChange={action => onDecision(action)}
          onCancel={() => onDecision('cancel')}
        />
      </Box>
    </Dialog>
  )
}
