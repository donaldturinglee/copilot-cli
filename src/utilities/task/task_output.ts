/**
 * Dual-mode (`stdoutToFile` fd mode vs in-memory/spill pipe mode) output buffer
 * and shared 1s tail poller for shell and hook tasks.
 */

import { unlink } from 'fs/promises'
import { CircularBuffer } from '../circular_buffer.js'
import { logForDebugging } from '../debug.js'
import { readFileRange, tailFile } from '../fs_operations.js'
import { getMaxOutputLength } from '../shell/output_limits.js'
import { safeJoinLines } from '../string_utils.js'
import { DiskTaskOutput, getTaskOutputPath } from './disk_output.js'

const DEFAULT_MAX_MEMORY = 8 * 1024 * 1024 // 8MB
const POLL_INTERVAL_MS = 1000
const PROGRESS_TAIL_BYTES = 4096

export type TaskOutputProgressCallback = (
  lastLines: string,
  allLines: string,
  totalLines: number,
  totalBytes: number,
  isIncomplete: boolean,
) => void

const registry = new Map<string, TaskOutput>()
const activePolling = new Map<string, TaskOutput>()
let pollIntervalHandle: ReturnType<typeof setInterval> | null = null

function tickActivePollers(): void {
  for (const [, entry] of activePolling) {
    entry.pollFileTailOnce()
  }
}

/**
 * Single source of truth for a shell or hook command's output, supporting both
 * direct file-descriptor streaming (`stdoutToFile = true`) and memory-buffered
 * pipe streaming with automatic disk spill past `maxMemory`.
 */
export class TaskOutput {
  readonly taskId: string
  readonly path: string
  readonly stdoutToFile: boolean
  private stdoutBuffer = ''
  private stderrBuffer = ''
  private disk: DiskTaskOutput | null = null
  private readonly recentLines = new CircularBuffer<string>(1000)
  private totalLineCount = 0
  private totalByteCount = 0
  private readonly maxMemory: number
  private onProgress: TaskOutputProgressCallback | null
  private isOutputFileRedundant = false
  private recordedOutputFileSize = 0

  constructor(
    taskId: string,
    onProgress: TaskOutputProgressCallback | null = null,
    stdoutToFile = false,
    maxMemory: number = DEFAULT_MAX_MEMORY,
  ) {
    this.taskId = taskId
    this.path = getTaskOutputPath(taskId)
    this.stdoutToFile = stdoutToFile
    this.maxMemory = maxMemory
    this.onProgress = onProgress

    if (stdoutToFile && onProgress) {
      registry.set(taskId, this)
    }
  }

  static startPolling(taskId: string): void {
    const instance = registry.get(taskId)
    if (!instance || !instance.onProgress) {
      return
    }
    activePolling.set(taskId, instance)
    if (!pollIntervalHandle) {
      pollIntervalHandle = setInterval(tickActivePollers, POLL_INTERVAL_MS)
      pollIntervalHandle.unref()
    }
  }

  static stopPolling(taskId: string): void {
    activePolling.delete(taskId)
    if (activePolling.size === 0 && pollIntervalHandle) {
      clearInterval(pollIntervalHandle)
      pollIntervalHandle = null
    }
  }

  pollFileTailOnce(): void {
    if (!this.onProgress) {
      return
    }
    void tailFile(this.path, PROGRESS_TAIL_BYTES).then(
      ({ content, bytesRead, bytesTotal }) => {
        if (!this.onProgress) {
          return
        }
        if (!content) {
          this.onProgress('', '', this.totalLineCount, bytesTotal, false)
          return
        }
        let pos = content.length
        let n5 = 0
        let n100 = 0
        let lineCount = 0
        while (pos > 0) {
          pos = content.lastIndexOf('\n', pos - 1)
          lineCount++
          if (lineCount === 5) n5 = pos <= 0 ? 0 : pos + 1
          if (lineCount === 100) n100 = pos <= 0 ? 0 : pos + 1
        }
        const totalLines =
          bytesRead >= bytesTotal
            ? lineCount
            : Math.max(
                this.totalLineCount,
                Math.round((bytesTotal / bytesRead) * lineCount),
              )
        this.totalLineCount = totalLines
        this.totalByteCount = bytesTotal
        this.onProgress(
          content.slice(n5),
          content.slice(n100),
          totalLines,
          bytesTotal,
          bytesRead < bytesTotal,
        )
      },
      () => {
        // Output file may not exist yet.
      },
    )
  }

  writeStdout(data: string): void {
    this.writeBuffered(data, false)
  }

  writeStderr(data: string): void {
    this.writeBuffered(data, true)
  }

  appendStdout(data: string): void {
    this.writeBuffered(data, false)
  }

  appendStderr(data: string): void {
    this.writeBuffered(data, true)
  }

  getTotalBytes(): number {
    return this.totalByteCount
  }

  exceedsMaxDiskSize(): boolean {
    return Boolean(this.disk?.isCapped)
  }

  close(): void {
    void this.flush()
    TaskOutput.stopPolling(this.taskId)
    registry.delete(this.taskId)
  }

  cleanup(): void {
    this.clear()
    void this.deleteOutputFile()
  }

  private writeBuffered(data: string, isStderr: boolean): void {
    this.totalByteCount += data.length
    this.updateProgressFromPipe(data)

    if (this.disk) {
      this.disk.append(isStderr ? `[stderr] ${data}` : data)
      return
    }

    const totalMem =
      this.stdoutBuffer.length + this.stderrBuffer.length + data.length
    if (totalMem > this.maxMemory) {
      this.spillBuffersToDisk(isStderr ? data : null, isStderr ? null : data)
      return
    }

    if (isStderr) {
      this.stderrBuffer += data
    } else {
      this.stdoutBuffer += data
    }
  }

  private updateProgressFromPipe(data: string): void {
    const maxProgressBytes = 4096
    const maxProgressLines = 100

    let lineCount = 0
    const lines: string[] = []
    let extractedBytes = 0
    let pos = data.length

    while (pos > 0) {
      const prev = data.lastIndexOf('\n', pos - 1)
      if (prev === -1) {
        break
      }
      lineCount++
      if (
        lines.length < maxProgressLines &&
        extractedBytes < maxProgressBytes
      ) {
        const lineLen = pos - prev - 1
        if (lineLen > 0 && lineLen <= maxProgressBytes - extractedBytes) {
          const line = data.slice(prev + 1, pos)
          if (line.trim()) {
            lines.push(Buffer.from(line).toString())
            extractedBytes += lineLen
          }
        }
      }
      pos = prev
    }

    this.totalLineCount += lineCount
    for (let i = lines.length - 1; i >= 0; i--) {
      this.recentLines.add(lines[i]!)
    }

    if (this.onProgress && lines.length > 0) {
      const recent = this.recentLines.getRecent(5)
      this.onProgress(
        safeJoinLines(recent, '\n'),
        safeJoinLines(this.recentLines.getRecent(100), '\n'),
        this.totalLineCount,
        this.totalByteCount,
        this.disk !== null,
      )
    }
  }

  private spillBuffersToDisk(
    stderrChunk: string | null,
    stdoutChunk: string | null,
  ): void {
    this.disk = new DiskTaskOutput(this.taskId)
    if (this.stdoutBuffer) {
      this.disk.append(this.stdoutBuffer)
      this.stdoutBuffer = ''
    }
    if (this.stderrBuffer) {
      this.disk.append(`[stderr] ${this.stderrBuffer}`)
      this.stderrBuffer = ''
    }
    if (stdoutChunk) {
      this.disk.append(stdoutChunk)
    }
    if (stderrChunk) {
      this.disk.append(`[stderr] ${stderrChunk}`)
    }
  }

  async getStdout(): Promise<string> {
    if (this.stdoutToFile) {
      return this.readStdoutFromFile()
    }
    if (this.disk) {
      const recent = this.recentLines.getRecent(5)
      const tail = safeJoinLines(recent, '\n')
      const sizeKb = Math.round(this.totalByteCount / 1024)
      const notice = `\nOutput truncated (${sizeKb}KB total). Full output saved to: ${this.path}`
      return tail ? tail + notice : notice.trimStart()
    }
    return this.stdoutBuffer
  }

  private async readStdoutFromFile(): Promise<string> {
    const maxBytes = getMaxOutputLength()
    try {
      const result = await readFileRange(this.path, 0, maxBytes)
      if (!result) {
        this.isOutputFileRedundant = true
        return ''
      }
      this.recordedOutputFileSize = result.bytesTotal
      this.isOutputFileRedundant = result.bytesTotal <= result.bytesRead
      return result.content
    } catch (err) {
      const code =
        err instanceof Error && 'code' in err ? String(err.code) : 'unknown'
      logForDebugging(
        `TaskOutput.readStdoutFromFile: failed to read ${this.path} (${code}): ${err}`,
      )
      return `<bash output unavailable: output file ${this.path} could not be read (${code}).>`
    }
  }

  getStderr(): string {
    if (this.disk) {
      return ''
    }
    return this.stderrBuffer
  }

  get isOverflowed(): boolean {
    return this.disk !== null
  }

  get totalLines(): number {
    return this.totalLineCount
  }

  get totalBytes(): number {
    return this.totalByteCount
  }

  get outputFileRedundant(): boolean {
    return this.isOutputFileRedundant
  }

  get outputFileSize(): number {
    return this.recordedOutputFileSize
  }

  spillToDisk(): void {
    if (!this.disk) {
      this.spillBuffersToDisk(null, null)
    }
  }

  async flush(): Promise<void> {
    await this.disk?.flush()
  }

  async deleteOutputFile(): Promise<void> {
    try {
      await unlink(this.path)
    } catch {
      // Output file may already be deleted.
    }
  }

  clear(): void {
    this.stdoutBuffer = ''
    this.stderrBuffer = ''
    this.recentLines.clear()
    this.onProgress = null
    this.disk?.cancel()
    TaskOutput.stopPolling(this.taskId)
    registry.delete(this.taskId)
  }
}
