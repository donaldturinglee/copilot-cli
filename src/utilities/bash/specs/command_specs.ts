/**
 * Per-command read-only argument validators for wrapper & developer inspection
 * commands (`time`, `timeout`, `nohup`, `nice`, `env`, `alias`, `pyright`,
 * `tsc`, `biome`, `ruff`, `gh`, `tar`, `unzip`).
 *
 * SECURITY INVARIANTS:
 * - Fail-closed on unrecognized flags, mutating options, or shell-executing
 *   callbacks (e.g., `tar --to-command`, `env -S`, `env KEY=VAL`, `gh -w`).
 * - `nohup` without stdout+stderr redirected to `/dev/null` creates/appends
 *   `nohup.out` on disk and is NEVER read-only unless both stdout and stderr
 *   redirect to `/dev/null`!
 */

import type { Redirect, SimpleCommand } from '../ast.js'

export type InnerCommandValidator = (
  innerCommand: SimpleCommand,
  depth: number,
) => boolean

export interface CommandSpecContext {
  command: SimpleCommand
  validateInner: InnerCommandValidator
  depth?: number
}

export type CommandReadOnlyValidator = (ctx: CommandSpecContext) => boolean

const MAX_WRAPPER_DEPTH = 8

/**
 * Tracks left-to-right Bash file descriptor redirections to prove that BOTH
 * stdout (fd 1) and stderr (fd 2) resolve to `/dev/null` (required for `nohup`
 * so `nohup.out` is never created on disk).
 */
export function areStdoutAndStderrRedirectedToDevNull(
  redirects: readonly Redirect[],
): boolean {
  let stdoutDevNull = false
  let stderrDevNull = false

  for (const redir of redirects) {
    if (redir.op === '&>' || redir.op === '&>>') {
      const isNull = redir.target === '/dev/null'
      stdoutDevNull = isNull
      stderrDevNull = isNull
      continue
    }

    if (redir.op === '>' || redir.op === '>>' || redir.op === '>|') {
      if (redir.fd === undefined || redir.fd === 1) {
        stdoutDevNull = redir.target === '/dev/null'
      } else if (redir.fd === 2) {
        stderrDevNull = redir.target === '/dev/null'
      }
      continue
    }

    if (redir.op === '>&') {
      if (redir.fd === 2 && redir.target === '1') {
        stderrDevNull = stdoutDevNull
      } else if ((redir.fd === undefined || redir.fd === 1) && redir.target === '2') {
        stdoutDevNull = stderrDevNull
      } else if (redir.fd === undefined && redir.target === '/dev/null') {
        stdoutDevNull = true
        stderrDevNull = true
      }
    }
  }

  return stdoutDevNull && stderrDevNull
}

function makeUnwrappedSimpleCommand(
  parent: SimpleCommand,
  innerArgv: string[],
): SimpleCommand {
  return {
    argv: innerArgv,
    envVars: parent.envVars,
    redirects: parent.redirects,
    text: innerArgv.join(' '),
  }
}

const TIME_SAFE_FLAGS = new Set([
  '-p',
  '--portability',
  '-v',
  '--verbose',
  '-q',
  '--quiet',
])

const validateTime: CommandReadOnlyValidator = ({
  command,
  validateInner,
  depth = 0,
}) => {
  if (depth >= MAX_WRAPPER_DEPTH) return false
  const args = command.argv.slice(1)
  let i = 0
  while (i < args.length) {
    const a = args[i]!
    if (a === '--') {
      i++
      break
    }
    if (
      a === '-o' ||
      a === '--output' ||
      a.startsWith('--output=') ||
      a === '-a' ||
      a === '--append' ||
      a === '-f' ||
      a === '--format' ||
      a.startsWith('--format=')
    ) {
      return false
    }
    if (a.startsWith('-')) {
      if (!TIME_SAFE_FLAGS.has(a)) return false
      i++
      continue
    }
    break
  }

  const innerArgv = args.slice(i)
  if (innerArgv.length === 0) {
    return true
  }
  return validateInner(makeUnwrappedSimpleCommand(command, innerArgv), depth + 1)
}

const TIMEOUT_DURATION_RE = /^\d+(?:\.\d+)?[smhd]?$/

const validateTimeout: CommandReadOnlyValidator = ({
  command,
  validateInner,
  depth = 0,
}) => {
  if (depth >= MAX_WRAPPER_DEPTH) return false
  const args = command.argv.slice(1)
  let i = 0
  while (i < args.length) {
    const a = args[i]!
    if (a === '--') {
      i++
      break
    }
    if (a === '-k' || a === '--kill-after' || a === '-s' || a === '--signal') {
      if (args[i + 1] === undefined) return false
      i += 2
      continue
    }
    if (a.startsWith('--kill-after=') || a.startsWith('--signal=')) {
      i++
      continue
    }
    if (
      a === '--preserve-status' ||
      a === '--foreground' ||
      a === '-v' ||
      a === '--verbose'
    ) {
      i++
      continue
    }
    if (a.startsWith('-')) {
      return false
    }
    break
  }

  const duration = args[i]
  if (!duration || !TIMEOUT_DURATION_RE.test(duration)) {
    return false
  }
  const innerArgv = args.slice(i + 1)
  if (innerArgv.length === 0) {
    return false
  }
  return validateInner(makeUnwrappedSimpleCommand(command, innerArgv), depth + 1)
}

const validateNohup: CommandReadOnlyValidator = ({
  command,
  validateInner,
  depth = 0,
}) => {
  if (depth >= MAX_WRAPPER_DEPTH) return false
  // CRITICAL: `nohup` writes `nohup.out` on disk unless stdout AND stderr go to `/dev/null`!
  if (!areStdoutAndStderrRedirectedToDevNull(command.redirects)) {
    return false
  }

  const args = command.argv.slice(1)
  let i = 0
  if (args[0] === '--') {
    i = 1
  } else if (args[0]?.startsWith('-')) {
    return false
  }

  const innerArgv = args.slice(i)
  if (innerArgv.length === 0) {
    return false
  }
  return validateInner(makeUnwrappedSimpleCommand(command, innerArgv), depth + 1)
}

const validateNice: CommandReadOnlyValidator = ({
  command,
  validateInner,
  depth = 0,
}) => {
  if (depth >= MAX_WRAPPER_DEPTH) return false
  const args = command.argv.slice(1)
  if (args.length === 0) {
    return true
  }

  let i = 0
  while (i < args.length) {
    const a = args[i]!
    if (a === '--') {
      i++
      break
    }
    if (a === '-n' || a === '--adjustment') {
      const val = args[i + 1]
      if (!val || !/^[+-]?\d+$/.test(val)) return false
      i += 2
      continue
    }
    if (/^-n[+-]?\d+$/.test(a) || /^--adjustment=[+-]?\d+$/.test(a) || /^--?\d+$/.test(a)) {
      i++
      continue
    }
    if (a.startsWith('-')) {
      return false
    }
    break
  }

  const innerArgv = args.slice(i)
  if (innerArgv.length === 0) {
    return false
  }
  return validateInner(makeUnwrappedSimpleCommand(command, innerArgv), depth + 1)
}

const validateEnv: CommandReadOnlyValidator = ({
  command,
  validateInner,
  depth = 0,
}) => {
  if (depth >= MAX_WRAPPER_DEPTH) return false
  if (command.envVars.length > 0) {
    return false
  }

  const args = command.argv.slice(1)
  if (args.length === 0) {
    return true
  }
  if (args.length === 1 && (args[0] === '-0' || args[0] === '--null')) {
    return true
  }

  let i = 0
  while (i < args.length) {
    const a = args[i]!
    if (a === '--') {
      i++
      break
    }
    // Reject any mutating exports (`KEY=VAL`) or environment/cwd-altering flags (`-u`, `-i`, `-S`, `-C`, `-`)
    if (a.startsWith('-') || a.includes('=')) {
      return false
    }
    break
  }

  const innerArgv = args.slice(i)
  if (innerArgv.length === 0) {
    return false
  }
  if (innerArgv[0]!.includes('=')) {
    return false
  }
  return validateInner(makeUnwrappedSimpleCommand(command, innerArgv), depth + 1)
}

const validateAlias: CommandReadOnlyValidator = ({ command }) => {
  const args = command.argv.slice(1)
  if (args.length === 0) {
    return true
  }

  let endOfFlags = false
  for (const arg of args) {
    if (!endOfFlags && arg === '--') {
      endOfFlags = true
      continue
    }
    if (!endOfFlags && arg.startsWith('-')) {
      if (arg !== '-p') {
        return false
      }
      continue
    }
    // `alias foo=bar` defines/mutates an alias; bare names without `=` only print existing definitions
    if (arg.includes('=')) {
      return false
    }
  }
  return true
}

const validatePyright: CommandReadOnlyValidator = ({ command }) => {
  const args = command.argv.slice(1)
  for (const arg of args) {
    if (
      arg === '--createstub' ||
      arg.startsWith('--createstub=') ||
      arg === '-w' ||
      arg === '--watch'
    ) {
      return false
    }
  }
  return true
}

const TSC_FORBIDDEN_FLAGS = new Set([
  '-b',
  '--build',
  '-w',
  '--watch',
  '--init',
  '--incremental',
  '--outFile',
  '--outDir',
  '--declaration',
  '-d',
  '--declarationDir',
  '--emitDeclarationOnly',
  '--sourceMap',
  '--inlineSourceMap',
  '--tsBuildInfoFile',
])

const validateTsc: CommandReadOnlyValidator = ({ command }) => {
  const args = command.argv.slice(1)
  let hasNoEmit = false

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--noEmit') {
      // Guard against `tsc --noEmit false` which re-enables emit in TypeScript CLI
      if (args[i + 1]?.toLowerCase() === 'false') {
        return false
      }
      hasNoEmit = true
      continue
    }
    if (arg.startsWith('--noEmit=')) {
      if (arg.slice('--noEmit='.length).toLowerCase() === 'false') {
        return false
      }
      hasNoEmit = true
      continue
    }
    if (
      TSC_FORBIDDEN_FLAGS.has(arg) ||
      arg.startsWith('--outFile=') ||
      arg.startsWith('--outDir=') ||
      arg.startsWith('--declarationDir=') ||
      arg.startsWith('--tsBuildInfoFile=')
    ) {
      return false
    }
  }

  return hasNoEmit
}

const BIOME_MUTATING_FLAGS = new Set([
  '--write',
  '--apply',
  '--apply-unsafe',
  '--unsafe',
  '--fix',
])

const BIOME_READ_ONLY_SUBCOMMANDS = new Set(['check', 'ci', 'lint'])

const validateBiome: CommandReadOnlyValidator = ({ command }) => {
  const args = command.argv.slice(1)
  if (args.length === 0) return false
  if (args.length === 1 && (args[0] === '--version' || args[0] === '-V')) {
    return true
  }

  const sub = args[0]!
  if (!BIOME_READ_ONLY_SUBCOMMANDS.has(sub)) {
    return false
  }

  for (const arg of args.slice(1)) {
    if (
      BIOME_MUTATING_FLAGS.has(arg) ||
      arg.startsWith('--write=') ||
      arg.startsWith('--apply=')
    ) {
      return false
    }
  }
  return true
}

const RUFF_MUTATING_FLAGS = new Set([
  '--fix',
  '--fix-only',
  '-e',
  '--unsafe-fixes',
  '--add-noqa',
  '-w',
  '--watch',
])

const validateRuff: CommandReadOnlyValidator = ({ command }) => {
  const args = command.argv.slice(1)
  if (args.length === 0) return false
  if (args.length === 1 && (args[0] === '--version' || args[0] === '-V' || args[0] === 'version')) {
    return true
  }

  const sub = args[0]!
  if (sub === 'rule' || sub === 'linter') {
    return true
  }
  if (sub !== 'check') {
    return false
  }

  for (const arg of args.slice(1)) {
    if (
      RUFF_MUTATING_FLAGS.has(arg) ||
      arg.startsWith('--fix=') ||
      arg.startsWith('--add-noqa=')
    ) {
      return false
    }
  }
  return true
}

const GH_ALLOWED_SUBCOMMANDS: Readonly<Record<string, ReadonlySet<string>>> = {
  pr: new Set(['view', 'list', 'diff', 'checks', 'status']),
  issue: new Set(['view', 'list', 'status']),
  repo: new Set(['view']),
  auth: new Set(['status']),
}

const validateGh: CommandReadOnlyValidator = ({ command }) => {
  const args = command.argv.slice(1)
  let i = 0
  while (i < args.length) {
    const a = args[i]!
    if (a === '-R' || a === '--repo') {
      if (args[i + 1] === undefined) return false
      i += 2
      continue
    }
    if (a.startsWith('--repo=')) {
      i++
      continue
    }
    break
  }

  const group = args[i]
  if (!group) return false

  let restStart = i + 1
  if (group === 'status') {
    // Top-level `gh status`
  } else {
    const allowedActions = GH_ALLOWED_SUBCOMMANDS[group]
    const action = args[i + 1]
    if (!allowedActions || !action || !allowedActions.has(action)) {
      return false
    }
    restStart = i + 2
  }

  const subArgs = args.slice(restStart)
  for (let j = 0; j < subArgs.length; j++) {
    const a = subArgs[j]!
    // Disallow opening external browser windows or watching indefinitely
    if (a === '-w' || a === '--web' || a === '--watch') {
      return false
    }
    // Guard against jq `system(...)` inside `--jq`
    if ((a === '-q' || a === '--jq') && subArgs[j + 1] && /\bsystem\s*\(/.test(subArgs[j + 1]!)) {
      return false
    }
    if (a.startsWith('--jq=') && /\bsystem\s*\(/.test(a)) {
      return false
    }
  }

  return true
}

const TAR_EXEC_FLAGS = new Set([
  '--to-command',
  '--checkpoint-action',
  '--use-compress-program',
  '-I',
  '--info-script',
  '-F',
  '--new-volume-script',
  '--rmt-command',
  '--rsh-command',
])

const TAR_MUTATING_LONG_FLAGS = new Set([
  '--extract',
  '--get',
  '--create',
  '--append',
  '--update',
  '--delete',
  '--concatenate',
  '--catenate',
  '--diff',
  '--compare',
])

const validateTar: CommandReadOnlyValidator = ({ command }) => {
  const args = command.argv.slice(1)
  if (args.length === 0) return false

  let hasListFlag = false

  for (let i = 0; i < args.length; i++) {
    const a = args[i]!

    if (
      TAR_EXEC_FLAGS.has(a) ||
      TAR_MUTATING_LONG_FLAGS.has(a) ||
      a.startsWith('--to-command=') ||
      a.startsWith('--checkpoint-action=') ||
      a.startsWith('--use-compress-program=') ||
      a.startsWith('--info-script=') ||
      a.startsWith('--new-volume-script=') ||
      a.startsWith('--rsh-command=') ||
      a.startsWith('--rmt-command=')
    ) {
      return false
    }

    if (a === '--list') {
      hasListFlag = true
      continue
    }

    // Legacy un-dashed first option bundle, e.g. `tar tf archive.tar` or `tar tvzf archive.tgz`
    if (i === 0 && !a.startsWith('-')) {
      if (/[xcruAdFI]/.test(a)) {
        return false
      }
      if (/^[tvzjJaf]+$/.test(a) && a.includes('t')) {
        hasListFlag = true
        if (a.endsWith('f')) {
          if (args[i + 1] === undefined) return false
          i++
        }
        continue
      }
      return false
    }

    if (a.startsWith('--')) {
      if (a === '--file') {
        if (args[i + 1] === undefined) return false
        i++
        continue
      }
      if (a.startsWith('--file=') || a === '--verbose' || a === '--gzip' || a === '--gunzip' || a === '--bzip2' || a === '--xz' || a === '--zstd' || a === '--auto-compress') {
        continue
      }
      return false
    }

    if (a.startsWith('-') && a.length > 1) {
      const flags = a.slice(1)
      if (/[xcruAdFI]/.test(flags)) {
        return false
      }
      if (!/^[tvzjJaf]+$/.test(flags)) {
        return false
      }
      if (flags.includes('t')) {
        hasListFlag = true
      }
      if (flags.endsWith('f')) {
        if (args[i + 1] === undefined) return false
        i++
      }
    }
  }

  return hasListFlag
}

const validateUnzip: CommandReadOnlyValidator = ({ command }) => {
  const args = command.argv.slice(1)
  if (args.length === 0) return false

  let hasListFlag = false
  let hasArchiveArg = false
  let endOfFlags = false

  for (const a of args) {
    if (!endOfFlags && a === '--') {
      endOfFlags = true
      continue
    }
    if (!endOfFlags && a.startsWith('-')) {
      // Only allow list/quiet/verbose flags (`-l`, `-v`, `-q`, `-lq`, `-lv`, `-ql`, `-vl`)
      if (!/^-[lqv]+$/.test(a)) {
        return false
      }
      if (a.includes('l')) {
        hasListFlag = true
      }
      continue
    }
    hasArchiveArg = true
  }

  return hasListFlag && hasArchiveArg
}

export const COMMAND_READ_ONLY_SPECS: Readonly<
  Record<string, CommandReadOnlyValidator>
> = {
  time: validateTime,
  timeout: validateTimeout,
  nohup: validateNohup,
  nice: validateNice,
  env: validateEnv,
  alias: validateAlias,
  pyright: validatePyright,
  tsc: validateTsc,
  biome: validateBiome,
  ruff: validateRuff,
  gh: validateGh,
  tar: validateTar,
  unzip: validateUnzip,
}

export function hasCommandReadOnlySpec(bin: string): boolean {
  return Object.prototype.hasOwnProperty.call(COMMAND_READ_ONLY_SPECS, bin)
}

export function validateCommandReadOnlySpec(
  bin: string,
  ctx: CommandSpecContext,
): boolean {
  const spec = COMMAND_READ_ONLY_SPECS[bin]
  if (!spec) {
    return false
  }
  return spec(ctx)
}
