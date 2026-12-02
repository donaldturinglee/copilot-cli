export function singleQuotePosix(arg: string): string {
  return `'${arg.replace(/'/g, "'\\''")}'`
}

export function buildTerminalLaunchCommand(opts: {
  execPath: string
  cwd: string
  prefill?: string
  platform?: NodeJS.Platform
}): { command: string; args: string[] } {
  const platform = opts.platform ?? process.platform
  const cliArgs = opts.prefill ? ['--prefill', opts.prefill] : []

  if (platform === 'win32') {
    return {
      command: 'wt.exe',
      args: ['-d', opts.cwd, opts.execPath, ...cliArgs],
    }
  }
  if (platform === 'darwin') {
    const inner = [
      'cd',
      singleQuotePosix(opts.cwd),
      '&&',
      singleQuotePosix(opts.execPath),
      ...cliArgs.map(singleQuotePosix),
    ].join(' ')
    return {
      command: 'osascript',
      args: ['-e', `tell application "Terminal" to do script ${JSON.stringify(inner)}`],
    }
  }
  return {
    command: 'x-terminal-emulator',
    args: ['--working-directory', opts.cwd, '-e', opts.execPath, ...cliArgs],
  }
}
