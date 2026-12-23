/**
 * Baseline fail-closed read-only shell command classification (token-level,
 * zero shell metacharacters) integrated with per-command read-only argument
 * specs (`command_specs.ts`).
 *
 * Full `tree-sitter-bash` AST verification with pipeline & redirection
 * inspection lives in `src/tools/bash_tool/read_only_validation.ts`.
 */

import type { SimpleCommand } from '../bash/ast.js'
import {
  hasCommandReadOnlySpec,
  validateCommandReadOnlySpec,
} from '../bash/specs/command_specs.js'

const SIMPLE_READ_ONLY_COMMANDS = new Set([
  'ls',
  'pwd',
  'whoami',
  'date',
  'uname',
  'echo',
  'printf',
  'cat',
  'head',
  'tail',
  'wc',
  'which',
  'where',
  'type',
  'printenv',
  'true',
  'false',
])

const READ_ONLY_GIT_SUBCOMMANDS = new Set([
  'status',
  'log',
  'diff',
  'show',
  'branch',
  'rev-parse',
  'describe',
  'ls-files',
  'blame',
])

const SHELL_METACHARS = /[;&|><`$(){}[\]\n]/

function validateTokensReadOnly(
  tokens: string[],
  depth = 0,
): boolean {
  if (tokens.length === 0) return false
  const rawCmd = tokens[0]!
  const cmd = rawCmd.split('/').pop() ?? rawCmd

  if (hasCommandReadOnlySpec(cmd)) {
    const simpleCmd: SimpleCommand = {
      argv: tokens,
      envVars: [],
      redirects: [],
      text: tokens.join(' '),
    }
    return validateCommandReadOnlySpec(cmd, {
      command: simpleCmd,
      validateInner: (inner, nextDepth) =>
        validateTokensReadOnly(inner.argv, nextDepth),
      depth,
    })
  }

  if (SIMPLE_READ_ONLY_COMMANDS.has(cmd)) {
    return true
  }

  if (cmd === 'git') {
    if (tokens.some(t => t === '-c' || t.startsWith('-c') || t.startsWith('--config-env'))) {
      return false
    }
    const sub = tokens[1]
    if (sub && READ_ONLY_GIT_SUBCOMMANDS.has(sub)) {
      if (
        sub === 'branch' &&
        (tokens.some(
          t =>
            t === '-d' ||
            t === '-D' ||
            t === '--delete' ||
            t === '-m' ||
            t === '-M' ||
            t === '--move',
        ) ||
          (tokens.slice(2).some(t => !t.startsWith('-')) &&
            !tokens.includes('--list') &&
            !tokens.includes('-l')))
      ) {
        return false
      }
      return true
    }
  }

  return false
}

/**
 * Conservatively identifies simple read-only shell commands with no shell
 * metacharacters, redirections, or command substitutions.
 */
export function isSimpleReadOnlyCommand(command: string): boolean {
  const trimmed = command.trim()
  if (!trimmed || SHELL_METACHARS.test(trimmed)) {
    return false
  }
  const tokens = trimmed.split(/\s+/)
  return validateTokensReadOnly(tokens, 0)
}
