/**
 * Shell completion script generator for Copilot CLI across
 * `bash`, `zsh`, `fish`, and `powershell`.
 */

export const SUPPORTED_SHELLS = ['bash', 'zsh', 'fish', 'powershell'] as const
export type SupportedShell = (typeof SUPPORTED_SHELLS)[number]

export const DEFAULT_CLI_SUBCOMMANDS = [
  'agents',
  'auth',
  'auto-mode',
  'completion',
  'doctor',
  'install',
  'log',
  'mcp',
  'open',
  'plugin',
  'remote-control',
  'rollback',
  'server',
  'setup-token',
  'ssh',
  'task',
  'up',
  'update',
] as const

export const DEFAULT_GLOBAL_FLAGS = [
  '--help',
  '-h',
  '--version',
  '-v',
  '--print',
  '-p',
  '--provider',
  '--api-base-url',
  '--model',
  '--effort',
  '--agent',
  '--agents',
  '--continue',
  '-c',
  '--resume',
  '-r',
  '--fork-session',
  '--debug',
  '-d',
  '--debug-file',
  '--verbose',
  '--bare',
  '--permission-mode',
  '--dangerously-skip-permissions',
  '--output-format',
  '--input-format',
  '--json-schema',
  '--system-prompt',
  '--append-system-prompt',
  '--settings',
  '--setting-sources',
  '--add-dir',
  '--plugin-dir',
  '--mcp-config',
  '--strict-mcp-config',
  '--allowed-tools',
  '--disallowed-tools',
  '--tools',
  '--worktree',
  '-w',
  '--tmux',
  '--ide',
  '--session-id',
  '--name',
  '-n',
  '--max-budget-usd',
  '--fallback-model',
] as const

const NESTED_SUBCOMMANDS: Readonly<Record<string, readonly string[]>> = {
  auth: ['login', 'logout', 'status'],
  'auto-mode': ['defaults', 'config', 'critique'],
  completion: ['bash', 'zsh', 'fish', 'powershell'],
  log: ['error', 'export'],
  mcp: [
    'serve',
    'add',
    'remove',
    'list',
    'get',
    'add-json',
    'add-from-claude-desktop',
    'import-from-client',
    'reset-project-choices',
  ],
  plugin: [
    'validate',
    'list',
    'install',
    'uninstall',
    'enable',
    'disable',
    'update',
    'marketplace',
  ],
  server: ['start', 'ssh', 'open'],
  task: ['create', 'list', 'get', 'update', 'delete', 'dir'],
}

const SUBCOMMAND_DESCRIPTIONS: Readonly<Record<string, string>> = {
  agents: 'List configured agents',
  auth: 'Manage authentication',
  'auto-mode': 'Inspect and critique auto permission mode rules',
  completion: 'Generate shell completion scripts',
  doctor: 'Check the health of your installation',
  install: 'Install native build',
  log: 'Inspect and export diagnostic and session logs',
  mcp: 'Configure and manage MCP servers',
  open: 'Connect to a DirectConnect server session',
  plugin: 'Manage plugins and marketplaces',
  'remote-control': 'Start a Remote Control Bridge session',
  rollback: 'Roll back to a previously installed native version',
  server: 'Start or connect to a DirectConnect server',
  'setup-token': 'Set up a long-lived authentication token',
  ssh: 'Launch Copilot CLI on a remote SSH host',
  task: 'Manage shared task board items',
  up: 'Self-update Copilot CLI binary',
  update: 'Check for updates and install if available',
}

export interface ShellCompletionSpec {
  binName?: string
  subcommands?: readonly string[]
  globalFlags?: readonly string[]
}

function sanitizeIdentifier(binName: string): string {
  const cleaned = binName.replace(/[^a-zA-Z0-9_]/g, '_')
  return /^[0-9]/.test(cleaned) ? `_${cleaned}` : cleaned || 'copilot'
}

function generateBashCompletion(
  binName: string,
  subcommands: readonly string[],
  globalFlags: readonly string[],
): string {
  const fnId = sanitizeIdentifier(binName)
  const subList = subcommands.join(' ')
  const flagList = globalFlags.join(' ')

  const caseBranches: string[] = []
  for (const sub of subcommands) {
    const nested = NESTED_SUBCOMMANDS[sub]
    if (nested && nested.length > 0) {
      caseBranches.push(
        `    ${sub})\n      COMPREPLY=( $(compgen -W "${nested.join(' ')} --help" -- "\${cur}") )\n      return 0\n      ;;`,
      )
    }
  }

  return `# bash completion for ${binName}
_${fnId}_completions() {
  local cur prev cmd
  COMPREPLY=()
  cur="\${COMP_WORDS[COMP_CWORD]}"
  prev="\${COMP_WORDS[COMP_CWORD-1]}"
  cmd=""

  local i
  for (( i=1; i < COMP_CWORD; i++ )); do
    case "\${COMP_WORDS[i]}" in
      -*) ;;
      *)
        cmd="\${COMP_WORDS[i]}"
        break
        ;;
    esac
  done

  if [[ -z "\${cmd}" ]]; then
    if [[ "\${cur}" == -* ]]; then
      COMPREPLY=( $(compgen -W "${flagList}" -- "\${cur}") )
    else
      COMPREPLY=( $(compgen -W "${subList}" -- "\${cur}") )
    fi
    return 0
  fi

  case "\${cmd}" in
${caseBranches.join('\n')}
    *)
      if [[ "\${cur}" == -* ]]; then
        COMPREPLY=( $(compgen -W "${flagList}" -- "\${cur}") )
      fi
      ;;
  esac
  return 0
}

complete -F _${fnId}_completions ${binName}
`
}

function generateZshCompletion(
  binName: string,
  subcommands: readonly string[],
  globalFlags: readonly string[],
): string {
  const fnId = sanitizeIdentifier(binName)
  const subEntries = subcommands
    .map(sub => {
      const desc = (SUBCOMMAND_DESCRIPTIONS[sub] ?? `${sub} subcommand`).replace(
        /'/g,
        "''",
      )
      return `    '${sub}:${desc}'`
    })
    .join('\n')

  const flagEntries = globalFlags
    .filter(f => f.startsWith('--'))
    .map(flag => `    '${flag}[${flag.slice(2)} option]'`)
    .join(' \\\n')

  const nestedCases = subcommands
    .filter(sub => Boolean(NESTED_SUBCOMMANDS[sub]?.length))
    .map(sub => {
      const nested = NESTED_SUBCOMMANDS[sub]!
      return `        ${sub})\n          local -a subcmds\n          subcmds=(${nested.map(n => `'${n}'`).join(' ')})\n          _describe '${sub} subcommand' subcmds\n          ;;`
    })
    .join('\n')

  return `#compdef ${binName}

_${fnId}() {
  local curcontext="$curcontext" state line
  typeset -A opt_args

  local -a commands
  commands=(
${subEntries}
  )

  _arguments -C \\
${flagEntries} \\
    '1:command:->command' \\
    '*::arg:->args'

  case "$state" in
    command)
      _describe -t commands '${binName} command' commands
      ;;
    args)
      case "$line[1]" in
${nestedCases}
      esac
      ;;
  esac
}

compdef _${fnId} ${binName}
`
}

function generateFishCompletion(
  binName: string,
  subcommands: readonly string[],
  globalFlags: readonly string[],
): string {
  const lines: string[] = [
    `# fish completion for ${binName}`,
    `complete -c ${binName} -f`,
    '',
  ]

  for (const sub of subcommands) {
    const desc = (SUBCOMMAND_DESCRIPTIONS[sub] ?? `${sub} command`).replace(
      /'/g,
      "\\'",
    )
    lines.push(
      `complete -c ${binName} -n "__fish_use_subcommand" -a "${sub}" -d '${desc}'`,
    )
    const nested = NESTED_SUBCOMMANDS[sub]
    if (nested) {
      for (const child of nested) {
        lines.push(
          `complete -c ${binName} -n "__fish_seen_subcommand_from ${sub}" -a "${child}"`,
        )
      }
    }
  }

  lines.push('')
  for (const flag of globalFlags) {
    if (flag.startsWith('--')) {
      const flagName = flag.slice(2)
      lines.push(
        `complete -c ${binName} -l "${flagName}" -d '${flag} option'`,
      )
    } else if (flag.startsWith('-') && flag.length === 2) {
      lines.push(
        `complete -c ${binName} -s "${flag.slice(1)}" -d '${flag} option'`,
      )
    }
  }

  lines.push('')
  return lines.join('\n')
}

function generatePowerShellCompletion(
  binName: string,
  subcommands: readonly string[],
  globalFlags: readonly string[],
): string {
  const escapedBin = binName.replace(/'/g, "''")
  const subArray = subcommands.map(s => `'${s.replace(/'/g, "''")}'`).join(', ')
  const flagArray = globalFlags
    .map(f => `'${f.replace(/'/g, "''")}'`)
    .join(', ')

  const nestedHashtableEntries = subcommands
    .filter(sub => Boolean(NESTED_SUBCOMMANDS[sub]?.length))
    .map(sub => {
      const nested = NESTED_SUBCOMMANDS[sub]!
        .map(n => `'${n.replace(/'/g, "''")}'`)
        .join(', ')
      return `    '${sub.replace(/'/g, "''")}' = @(${nested})`
    })
    .join('\n')

  return `# PowerShell completion for ${binName}
Register-ArgumentCompleter -Native -CommandName '${escapedBin}' -ScriptBlock {
  param($wordToComplete, $commandAst, $cursorPosition)

  $subcommands = @(${subArray})
  $globalFlags = @(${flagArray})
  $nestedMap = @{
${nestedHashtableEntries}
  }

  $elements = $commandAst.CommandElements
  $activeSubcommand = $null
  for ($i = 1; $i -lt $elements.Count; $i++) {
    $token = $elements[$i].ToString()
    if ($token -eq $wordToComplete) {
      continue
    }
    if (-not $token.StartsWith('-')) {
      $activeSubcommand = $token
      break
    }
  }

  $candidates = @()
  if ($wordToComplete.StartsWith('-')) {
    $candidates = $globalFlags
  } elseif ($null -ne $activeSubcommand -and $nestedMap.ContainsKey($activeSubcommand)) {
    $candidates = $nestedMap[$activeSubcommand]
  } else {
    $candidates = $subcommands
  }

  $candidates | Where-Object { $_ -like "$wordToComplete*" } | ForEach-Object {
    [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterValue', $_)
  }
}
`
}

export function generateShellCompletion(
  shell: SupportedShell,
  spec?: ShellCompletionSpec,
): string {
  const binName = spec?.binName?.trim() || 'copilot'
  const subcommands =
    spec?.subcommands && spec.subcommands.length > 0
      ? spec.subcommands
      : DEFAULT_CLI_SUBCOMMANDS
  const globalFlags =
    spec?.globalFlags && spec.globalFlags.length > 0
      ? spec.globalFlags
      : DEFAULT_GLOBAL_FLAGS

  switch (shell) {
    case 'bash':
      return generateBashCompletion(binName, subcommands, globalFlags)
    case 'zsh':
      return generateZshCompletion(binName, subcommands, globalFlags)
    case 'fish':
      return generateFishCompletion(binName, subcommands, globalFlags)
    case 'powershell':
      return generatePowerShellCompletion(binName, subcommands, globalFlags)
    default: {
      const exhaustiveCheck: never = shell
      throw new Error(
        `Unsupported shell "${String(exhaustiveCheck)}". Expected one of: ${SUPPORTED_SHELLS.join(', ')}.`,
      )
    }
  }
}
