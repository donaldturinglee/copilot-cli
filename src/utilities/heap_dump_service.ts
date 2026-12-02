import { mkdirSync } from 'fs'
import { join } from 'path'
import * as v8 from 'v8'
import { getClaudeConfigHomeDir } from './env_utils.js'

export function captureHeapSnapshot(targetDir?: string): string {
  const dir = targetDir ?? join(getClaudeConfigHomeDir(), 'heapdumps')
  mkdirSync(dir, { recursive: true })
  const filePath = join(dir, `heap-${process.pid}-${Date.now()}.heapsnapshot`)
  return v8.writeHeapSnapshot(filePath)
}
