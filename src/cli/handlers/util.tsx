import React from 'react'
import { App } from '../../components/app.js'
import { Box, render, Text } from '../../ink.js'
import { Doctor } from '../../screens/doctor.js'
import { logEvent } from '../../services/analytics/index.js'
import { createAppStateStore } from '../../state/app_state_store.js'
import { isAnthropicAuthEnabled } from '../../utilities/auth.js'
import { getCwd } from '../../utilities/cwd.js'
import { runDoctorDiagnostics } from '../../utilities/doctor_diagnostic.js'

export async function setupTokenHandler(options?: {
  skipExit?: boolean
}): Promise<void> {
  logEvent('copilot_setup_token_command', {})
  const showAuthWarning = !isAnthropicAuthEnabled()
  if (showAuthWarning) {
    process.stderr.write(
      'Warning: Authentication is already configured via environment variable or apiKeyHelper.\n',
    )
  }
  const { OauthService } = await import('../../services/oauth/index.js')
  const { installOAuthTokens } = await import('./auth.js')
  const service = new OauthService()
  try {
    const tokens = await service.startOauthFlow(
      url => {
        process.stdout.write(
          `Open the following URL to create a long-lived setup token:\n${url}\n`,
        )
      },
      { loginWithClaudeAi: true, inferenceOnly: true },
    )
    await installOAuthTokens(tokens)
    process.stdout.write('Setup token configured.\n')
    if (!options?.skipExit) process.exit(0)
  } finally {
    service.cleanup()
  }
}

export async function doctorHandler(options?: {
  skipExit?: boolean
}): Promise<void> {
  logEvent('copilot_doctor_command', {})
  const report = runDoctorDiagnostics({ cwd: getCwd() })
  if (!process.stdout.isTTY) {
    for (const check of report.checks) {
      const badge =
        check.status === 'pass'
          ? '[OK]'
          : check.status === 'warn'
            ? '[WARN]'
            : '[FAIL]'
      process.stdout.write(`${badge} ${check.label}: ${check.detail}\n`)
    }
    if (!options?.skipExit) {
      process.exit(report.hasFailures ? 1 : 0)
    }
    return
  }

  const store = createAppStateStore()
  await new Promise<void>(resolve => {
    const inst = render(
      <App store={store}>
        <Box flexDirection="column">
          <Doctor
            report={report}
            onDone={() => {
              inst.unmount()
              resolve()
            }}
          />
          <Text>Press Esc to exit</Text>
        </Box>
      </App>,
      { exitOnCtrlC: false },
    )
  })
  if (!options?.skipExit) {
    process.exit(report.hasFailures ? 1 : 0)
  }
}

export async function installHandler(
  target: string | undefined,
  options: { force?: boolean; skipExit?: boolean } = {},
): Promise<void> {
  process.stdout.write(
    `Copilot CLI native target: ${target ?? 'latest'}${options.force ? ' (--force)' : ''}\n`,
  )
  if (!options.skipExit) {
    process.exit(0)
  }
}
