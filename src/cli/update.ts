import { installLatest } from '../utilities/native_installer/index.js'

export async function updateHandler(options?: {
  target?: string
  force?: boolean
  baseDirOverride?: string
}): Promise<void> {
  process.stdout.write('Checking for updates...\n')
  const result = await installLatest({
    target: options?.target,
    force: options?.force,
    baseDirOverride: options?.baseDirOverride,
  })
  for (const msg of result.messages) {
    const stream = msg.level === 'error' ? process.stderr : process.stdout
    stream.write(`${msg.message}\n`)
  }
  if (!result.success) {
    process.exitCode = 1
  }
}
