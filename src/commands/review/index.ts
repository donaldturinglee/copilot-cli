import type { Command } from '../../types/command.js'

export const reviewCommand: Command = {
  type: 'prompt',
  name: 'review',
  description: 'Review pull request or local branch changes for bugs and regressions',
  argumentHint: '[pr-number-or-branch]',
  progressMessage: 'Reviewing code changes',
  contentLength: 320,
  source: 'builtin',
  async getPromptForCommand(args: string) {
    const target = args.trim()
    const subject = target
      ? `Review the changes for PR/ref \`${target}\`.`
      : 'Review the uncommitted and current branch git diff against the base branch.'
    return [
      {
        type: 'text',
        text: `${subject}\n\nFocus on correctness bugs, security issues, edge cases, race conditions, and missing test coverage. Report concrete, actionable findings with file paths and line references.`,
      },
    ]
  },
}
