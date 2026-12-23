/**
 * CLI `copilot completion <shell>` subcommand handler.
 */

import {
  generateShellCompletion,
  SUPPORTED_SHELLS,
  type SupportedShell,
} from '../../utilities/bash/shell_completion.js'

function isSupportedShell(value: string): value is SupportedShell {
  return (SUPPORTED_SHELLS as readonly string[]).includes(value)
}

export async function completionHandler(
  shell: string,
  opts?: { binName?: string; silent?: boolean },
): Promise<string> {
  const normalized = shell.trim().toLowerCase()
  if (!isSupportedShell(normalized)) {
    throw new Error(
      `Unsupported shell "${shell}". Supported shells: ${SUPPORTED_SHELLS.join(', ')}.`,
    )
  }

  const script = generateShellCompletion(normalized, {
    binName: opts?.binName,
  })
  if (!opts?.silent) {
    process.stdout.write(script.endsWith('\n') ? script : `${script}\n`)
  }
  return script
}
