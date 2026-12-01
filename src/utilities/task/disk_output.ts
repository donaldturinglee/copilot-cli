/**
 * Symlink-safe asynchronous disk output writer and bounded reader for background
 * tasks (`O_NOFOLLOW | O_EXCL` on POSIX, `'wx'` on Windows, 5GB disk cap).
 */

import { randomBytes, constants as cryptoUnused } from 'crypto'
import { constants as fsConstants } from 'fs'
import {
  type FileHandle,
  mkdir,
  open,
  stat,
  symlink,
  unlink,
} from 'fs/promises'
import { join } from 'path'
import { getSessionId } from '../../bootstrap/state.js'
import { getErrnoCode } from '../errors.js'
import { readFileRange, tailFile } from '../fs_operations.js'
import { logError } from '../log.js'
import { getProjectTempDir } from '../permissions/filesystem.js'

const O_NOFOLLOW = fsConstants.O_NOFOLLOW ?? 0
const DEFAULT_MAX_READ_BYTES = 8 * 1024 * 1024 // 8MB

export const MAX_TASK_OUTPUT_BYTES = 5 * 1024 * 1024 * 1024
export const MAX_TASK_OUTPUT_BYTES_DISPLAY = '5GB'

const SHELL_ID_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz'

/**
 * Generates a prefixed 9-character base36 task ID (`b<8 base36>`).
 */
export function generateTaskId(prefix = 'b'): string {
  void cryptoUnused
  const bytes = randomBytes(8)
  let id = prefix
  for (let i = 0; i < 8; i++) {
    id += SHELL_ID_ALPHABET[bytes[i]! % SHELL_ID_ALPHABET.length]
  }
  return id
}

let cachedTaskOutputDir: string | undefined

/**
 * Returns the session-scoped task output directory, memoized on first access so
 * `/clear` session ID rotation keeps in-flight task output files reachable.
 */
export function getTaskOutputDir(): string {
  if (cachedTaskOutputDir === undefined) {
    cachedTaskOutputDir = join(getProjectTempDir(), getSessionId(), 'tasks')
  }
  return cachedTaskOutputDir
}

/**
 * Clears the memoized task output directory (test helper).
 */
export function resetTaskOutputDirForTesting(): void {
  cachedTaskOutputDir = undefined
}

async function ensureOutputDir(): Promise<void> {
  await mkdir(getTaskOutputDir(), { recursive: true, mode: 0o700 })
}

/**
 * Returns the canonical `.output` file path for `taskId`.
 */
export function getTaskOutputPath(taskId: string): string {
  return join(getTaskOutputDir(), `${taskId}.output`)
}

const pendingOps = new Set<Promise<unknown>>()

function track<T>(promise: Promise<T>): Promise<T> {
  pendingOps.add(promise)
  void promise.finally(() => pendingOps.delete(promise)).catch(() => {})
  return promise
}

/**
 * Asynchronous flat-queue disk writer for a single task's output stream.
 */
export class DiskTaskOutput {
  private readonly path: string
  private fileHandle: FileHandle | null = null
  private readonly queue: string[] = []
  private bytesWritten = 0
  private capped = false
  private flushPromise: Promise<void> | null = null
  private flushResolve: (() => void) | null = null
  private readonly maxBytes: number

  constructor(taskId: string, maxBytes: number = MAX_TASK_OUTPUT_BYTES) {
    this.path = getTaskOutputPath(taskId)
    this.maxBytes = maxBytes
  }

  append(content: string): void {
    if (this.capped) {
      return
    }
    this.bytesWritten += Buffer.byteLength(content, 'utf8')
    if (this.bytesWritten > this.maxBytes) {
      this.capped = true
      this.queue.push(
        `\n[output truncated: exceeded ${MAX_TASK_OUTPUT_BYTES_DISPLAY} disk cap]\n`,
      )
    } else {
      this.queue.push(content)
    }
    if (!this.flushPromise) {
      this.flushPromise = new Promise<void>(resolve => {
        this.flushResolve = resolve
      })
      void track(this.drain())
    }
  }

  flush(): Promise<void> {
    return this.flushPromise ?? Promise.resolve()
  }

  cancel(): void {
    this.queue.length = 0
  }

  get isCapped(): boolean {
    return this.capped
  }

  private async drainAllChunks(): Promise<void> {
    while (true) {
      try {
        if (!this.fileHandle) {
          await ensureOutputDir()
          this.fileHandle = await open(
            this.path,
            process.platform === 'win32'
              ? 'a'
              : fsConstants.O_WRONLY |
                  fsConstants.O_APPEND |
                  fsConstants.O_CREAT |
                  O_NOFOLLOW,
            0o600,
          )
        }
        while (true) {
          await this.writeAllChunks()
          if (this.queue.length === 0) {
            break
          }
        }
      } finally {
        if (this.fileHandle) {
          const handle = this.fileHandle
          this.fileHandle = null
          await handle.close()
        }
      }
      if (this.queue.length > 0) {
        continue
      }
      break
    }
  }

  private writeAllChunks(): Promise<void> {
    return this.fileHandle!.appendFile(this.queueToBuffers())
  }

  private queueToBuffers(): Buffer {
    const chunks = this.queue.splice(0, this.queue.length)
    let totalLength = 0
    for (const str of chunks) {
      totalLength += Buffer.byteLength(str, 'utf8')
    }
    const buffer = Buffer.allocUnsafe(totalLength)
    let offset = 0
    for (const str of chunks) {
      offset += buffer.write(str, offset, 'utf8')
    }
    return buffer
  }

  private async drain(): Promise<void> {
    try {
      await this.drainAllChunks()
    } catch (err) {
      logError(err)
      if (this.queue.length > 0) {
        try {
          await this.drainAllChunks()
        } catch (retryErr) {
          logError(retryErr)
        }
      }
    } finally {
      const resolve = this.flushResolve
      this.flushPromise = null
      this.flushResolve = null
      resolve?.()
    }
  }
}

const outputs = new Map<string, DiskTaskOutput>()

/**
 * Cancels pending writes, awaits in-flight disk operations, and clears registry (test helper).
 */
export async function clearTaskOutputsForTesting(): Promise<void> {
  for (const output of outputs.values()) {
    output.cancel()
  }
  while (pendingOps.size > 0) {
    await Promise.allSettled([...pendingOps])
  }
  outputs.clear()
}

function getOrCreateOutput(taskId: string): DiskTaskOutput {
  let output = outputs.get(taskId)
  if (!output) {
    output = new DiskTaskOutput(taskId)
    outputs.set(taskId, output)
  }
  return output
}

/**
 * Appends `content` asynchronously to `taskId`'s output file.
 */
export function appendTaskOutput(taskId: string, content: string): void {
  getOrCreateOutput(taskId).append(content)
}

/**
 * Flushes all queued writes for `taskId` to disk.
 */
export async function flushTaskOutput(taskId: string): Promise<void> {
  const output = outputs.get(taskId)
  if (output) {
    await output.flush()
  }
}

/**
 * Flushes and evicts `taskId`'s writer from memory without unlinking the file.
 */
export function evictTaskOutput(taskId: string): Promise<void> {
  return track(
    (async () => {
      const output = outputs.get(taskId)
      if (output) {
        await output.flush()
        outputs.delete(taskId)
      }
    })(),
  )
}

/**
 * Reads new output written since `fromOffset`, up to `maxBytes`.
 */
export async function getTaskOutputDelta(
  taskId: string,
  fromOffset: number,
  maxBytes: number = DEFAULT_MAX_READ_BYTES,
): Promise<{ content: string; newOffset: number }> {
  try {
    const result = await readFileRange(
      getTaskOutputPath(taskId),
      fromOffset,
      maxBytes,
    )
    if (!result) {
      return { content: '', newOffset: fromOffset }
    }
    return {
      content: result.content,
      newOffset: fromOffset + result.bytesRead,
    }
  } catch (err) {
    if (getErrnoCode(err) !== 'ENOENT') {
      logError(err)
    }
    return { content: '', newOffset: fromOffset }
  }
}

/**
 * Reads up to `maxBytes` from the tail of `taskId`'s output file.
 */
export async function getTaskOutput(
  taskId: string,
  maxBytes: number = DEFAULT_MAX_READ_BYTES,
): Promise<string> {
  try {
    const { content, bytesTotal, bytesRead } = await tailFile(
      getTaskOutputPath(taskId),
      maxBytes,
    )
    if (bytesTotal > bytesRead) {
      return `[${Math.round((bytesTotal - bytesRead) / 1024)}KB of earlier output omitted]\n${content}`
    }
    return content
  } catch (err) {
    if (getErrnoCode(err) !== 'ENOENT') {
      logError(err)
    }
    return ''
  }
}

/**
 * Returns the current byte size of `taskId`'s output file (`0` if missing).
 */
export async function getTaskOutputSize(taskId: string): Promise<number> {
  try {
    return (await stat(getTaskOutputPath(taskId))).size
  } catch (err) {
    if (getErrnoCode(err) !== 'ENOENT') {
      logError(err)
    }
    return 0
  }
}

/**
 * Cancels pending writes and unlinks `taskId`'s output file.
 */
export async function cleanupTaskOutput(taskId: string): Promise<void> {
  const output = outputs.get(taskId)
  if (output) {
    output.cancel()
    outputs.delete(taskId)
  }
  try {
    await unlink(getTaskOutputPath(taskId))
  } catch (err) {
    if (getErrnoCode(err) !== 'ENOENT') {
      logError(err)
    }
  }
}

/**
 * Exclusively creates an empty task output file (`O_NOFOLLOW | O_EXCL` on POSIX,
 * `'wx'` on Windows) to prevent symlink hijacking.
 */
export function initTaskOutput(taskId: string): Promise<string> {
  return track(
    (async () => {
      await ensureOutputDir()
      const outputPath = getTaskOutputPath(taskId)
      const fh = await open(
        outputPath,
        process.platform === 'win32'
          ? 'wx'
          : fsConstants.O_WRONLY |
              fsConstants.O_CREAT |
              fsConstants.O_EXCL |
              O_NOFOLLOW,
        0o600,
      )
      await fh.close()
      return outputPath
    })(),
  )
}

/**
 * Initializes `taskId`'s output path as a symlink to an existing sidechain
 * transcript file, falling back to a regular exclusive file on error/Windows EPERM.
 */
export function initTaskOutputAsSymlink(
  taskId: string,
  targetPath: string,
): Promise<string> {
  return track(
    (async () => {
      try {
        await ensureOutputDir()
        const outputPath = getTaskOutputPath(taskId)
        try {
          await symlink(
            targetPath,
            outputPath,
            process.platform === 'win32' ? 'file' : undefined,
          )
        } catch {
          await unlink(outputPath).catch(() => {})
          await symlink(
            targetPath,
            outputPath,
            process.platform === 'win32' ? 'file' : undefined,
          )
        }
        return outputPath
      } catch (err) {
        logError(err)
        return initTaskOutput(taskId)
      }
    })(),
  )
}
