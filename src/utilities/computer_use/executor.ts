import {
  EscapeEmergencyAbortMonitor,
  SYNTHETIC_ESCAPE_EXEMPTION_MS,
} from './escape_abort.js'
import {
  createOsComputerUseHostAdapter,
  scaleNormalizedCoordinates,
} from './host_adapter.js'
import {
  acquireComputerUseLock,
  type ComputerUseLockInfo,
  getDefaultComputerUseLockPath,
} from './lock.js'
import type {
  ComputerUseAction,
  ComputerUseActionResult,
  ComputerUseHostAdapter,
  DisplayGeometry,
} from './types.js'

export type ComputerUseExecutorOptions = {
  hostAdapter?: ComputerUseHostAdapter
  lockPath?: string
  pid?: number
  sessionId?: string
  isPidAlive?: (pid: number) => boolean
  exemptionWindowMs?: number
  sourceDimensions?: { width: number; height: number }
  now?: () => number
  onEmergencyAbort?: () => void
}

function isSyntheticEscapeKey(keySpec: string): boolean {
  const trimmed = keySpec.trim().toLowerCase()
  return trimmed === 'esc' || trimmed === 'escape'
}

export class ComputerUseExecutor {
  private readonly hostAdapter: ComputerUseHostAdapter
  private readonly lockPath: string
  private readonly pid: number
  private readonly sessionId: string
  private readonly isPidAlive?: (pid: number) => boolean
  private readonly sourceDimensions?: { width: number; height: number }
  private readonly now: () => number
  private readonly escapeMonitor: EscapeEmergencyAbortMonitor
  private sessionLockRelease: (() => void) | null = null
  private sessionLockInfo: ComputerUseLockInfo | null = null
  private activeAbortController: AbortController | null = null

  constructor(options?: ComputerUseExecutorOptions) {
    this.hostAdapter = options?.hostAdapter ?? createOsComputerUseHostAdapter()
    this.lockPath = options?.lockPath ?? getDefaultComputerUseLockPath()
    this.pid = options?.pid ?? process.pid
    this.sessionId = options?.sessionId ?? `cu-${process.pid}`
    this.isPidAlive = options?.isPidAlive
    this.sourceDimensions = options?.sourceDimensions
    this.now = options?.now ?? (() => Date.now())

    this.escapeMonitor = new EscapeEmergencyAbortMonitor({
      exemptionWindowMs:
        options?.exemptionWindowMs ?? SYNTHETIC_ESCAPE_EXEMPTION_MS,
      onEmergencyAbort: () => {
        this.activeAbortController?.abort()
        this.releaseSessionLock()
        options?.onEmergencyAbort?.()
      },
    })
  }

  get isAborted(): boolean {
    return this.escapeMonitor.isAborted
  }

  get hasActiveSessionLock(): boolean {
    return this.sessionLockRelease !== null
  }

  get lockInfo(): ComputerUseLockInfo | null {
    return this.sessionLockInfo
  }

  /**
   * Acquires and holds the system-wide Computer Use lock for an interactive
   * multi-action GUI session until `endSession()` or emergency Escape abort.
   */
  startSession():
    | { acquired: true; info: ComputerUseLockInfo }
    | { acquired: false; holder: ComputerUseLockInfo | null } {
    if (this.sessionLockRelease && this.sessionLockInfo) {
      return { acquired: true, info: this.sessionLockInfo }
    }
    const lock = acquireComputerUseLock({
      lockPath: this.lockPath,
      pid: this.pid,
      sessionId: this.sessionId,
      isPidAlive: this.isPidAlive,
    })
    if (!lock.acquired) {
      return { acquired: false, holder: lock.holder }
    }
    this.sessionLockRelease = lock.release
    this.sessionLockInfo = lock.info
    return { acquired: true, info: lock.info }
  }

  endSession(): void {
    this.activeAbortController?.abort()
    this.activeAbortController = null
    this.releaseSessionLock()
  }

  resetAbort(): void {
    this.escapeMonitor.reset()
  }

  /**
   * Feeds an observed physical/system `Escape` key press into the emergency
   * abort monitor. Returns `true` if emergency abort triggered, or `false` if
   * exempted because the agent just sent a synthetic `Escape` within 100ms.
   */
  handleObservedEscape(nowMs: number = this.now()): boolean {
    return this.escapeMonitor.handleObservedEscape(nowMs)
  }

  private releaseSessionLock(): void {
    const rel = this.sessionLockRelease
    this.sessionLockRelease = null
    this.sessionLockInfo = null
    if (rel) {
      rel()
    }
  }

  private resolveAndValidatePoint(
    rawX: number,
    rawY: number,
    display: DisplayGeometry,
    sourceDims?: { width: number; height: number },
  ):
    | { ok: true; x: number; y: number }
    | { ok: false; error: string } {
    if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) {
      return {
        ok: false,
        error: `Invalid non-finite coordinates (${rawX}, ${rawY}).`,
      }
    }

    const offsetX = display.offsetX ?? 0
    const offsetY = display.offsetY ?? 0

    if (sourceDims) {
      if (
        rawX < 0 ||
        rawY < 0 ||
        rawX > sourceDims.width ||
        rawY > sourceDims.height
      ) {
        return {
          ok: false,
          error: `Source coordinates (${rawX}, ${rawY}) exceed source bounds ${sourceDims.width}x${sourceDims.height}.`,
        }
      }
      const scaled = scaleNormalizedCoordinates(rawX, rawY, sourceDims, {
        width: display.width,
        height: display.height,
      })
      return {
        ok: true,
        x: offsetX + scaled.x,
        y: offsetY + scaled.y,
      }
    }

    const x = Math.round(rawX)
    const y = Math.round(rawY)
    if (
      x < offsetX ||
      x >= offsetX + display.width ||
      y < offsetY ||
      y >= offsetY + display.height
    ) {
      return {
        ok: false,
        error: `Coordinates (${x}, ${y}) are outside display bounds [${offsetX}..${offsetX + display.width - 1}, ${offsetY}..${offsetY + display.height - 1}].`,
      }
    }
    return { ok: true, x, y }
  }

  async execute(
    action: ComputerUseAction,
    options?: {
      sourceDimensions?: { width: number; height: number }
    },
  ): Promise<ComputerUseActionResult> {
    const startedAt = this.now()

    if (this.escapeMonitor.isAborted) {
      return {
        ok: false,
        action: action.action,
        abortedByUser: true,
        error: 'Computer Use aborted by emergency Escape hotkey.',
      }
    }

    let ephemeralRelease: (() => void) | null = null
    if (!this.sessionLockRelease) {
      const lock = acquireComputerUseLock({
        lockPath: this.lockPath,
        pid: this.pid,
        sessionId: this.sessionId,
        isPidAlive: this.isPidAlive,
      })
      if (!lock.acquired) {
        const holderDesc = lock.holder
          ? `PID ${lock.holder.pid} (session "${lock.holder.sessionId}")`
          : 'another process'
        return {
          ok: false,
          action: action.action,
          error: `Unable to acquire Computer Use lock: currently held by ${holderDesc}.`,
        }
      }
      ephemeralRelease = lock.release
    }

    const abortController = new AbortController()
    this.activeAbortController = abortController
    const effectiveSourceDims =
      options?.sourceDimensions ?? this.sourceDimensions

    try {
      switch (action.action) {
        case 'screenshot': {
          const shot = await this.hostAdapter.captureScreenshot(
            action.displayId,
          )
          return {
            ok: true,
            action: 'screenshot',
            screenshotBase64: shot.buffer.toString('base64'),
            mediaType: shot.mediaType,
            display: shot.display,
            durationMs: this.now() - startedAt,
          }
        }

        case 'mouse_move': {
          const display = await this.hostAdapter.getDisplayGeometry()
          const pt = this.resolveAndValidatePoint(
            action.x,
            action.y,
            display,
            effectiveSourceDims,
          )
          if (!pt.ok) {
            return {
              ok: false,
              action: 'mouse_move',
              error: pt.error,
              display,
            }
          }
          await this.hostAdapter.moveMouse(pt.x, pt.y)
          return {
            ok: true,
            action: 'mouse_move',
            cursor: { x: pt.x, y: pt.y },
            display,
            durationMs: this.now() - startedAt,
          }
        }

        case 'left_click':
        case 'right_click':
        case 'middle_click':
        case 'double_click':
        case 'triple_click': {
          const display = await this.hostAdapter.getDisplayGeometry()
          let coords: { x: number; y: number } | undefined
          if (action.x !== undefined || action.y !== undefined) {
            if (action.x === undefined || action.y === undefined) {
              return {
                ok: false,
                action: action.action,
                error: 'Both x and y coordinates must be provided together.',
                display,
              }
            }
            const pt = this.resolveAndValidatePoint(
              action.x,
              action.y,
              display,
              effectiveSourceDims,
            )
            if (!pt.ok) {
              return {
                ok: false,
                action: action.action,
                error: pt.error,
                display,
              }
            }
            coords = { x: pt.x, y: pt.y }
          }

          const button =
            action.action === 'right_click'
              ? 'right'
              : action.action === 'middle_click'
                ? 'middle'
                : 'left'
          const clickCount =
            action.action === 'triple_click'
              ? 3
              : action.action === 'double_click'
                ? 2
                : 1

          await this.hostAdapter.clickMouse(button, clickCount, coords)
          const cursor = coords ?? (await this.hostAdapter.getCursorPosition())
          return {
            ok: true,
            action: action.action,
            cursor,
            display,
            durationMs: this.now() - startedAt,
          }
        }

        case 'left_click_drag': {
          const display = await this.hostAdapter.getDisplayGeometry()
          const toPt = this.resolveAndValidatePoint(
            action.x,
            action.y,
            display,
            effectiveSourceDims,
          )
          if (!toPt.ok) {
            return {
              ok: false,
              action: 'left_click_drag',
              error: toPt.error,
              display,
            }
          }

          let fromCoords: { x: number; y: number }
          if (action.startX !== undefined || action.startY !== undefined) {
            if (action.startX === undefined || action.startY === undefined) {
              return {
                ok: false,
                action: 'left_click_drag',
                error:
                  'Both startX and startY coordinates must be provided together.',
                display,
              }
            }
            const fromPt = this.resolveAndValidatePoint(
              action.startX,
              action.startY,
              display,
              effectiveSourceDims,
            )
            if (!fromPt.ok) {
              return {
                ok: false,
                action: 'left_click_drag',
                error: fromPt.error,
                display,
              }
            }
            fromCoords = { x: fromPt.x, y: fromPt.y }
          } else {
            fromCoords = await this.hostAdapter.getCursorPosition()
          }

          await this.hostAdapter.dragMouse(fromCoords, {
            x: toPt.x,
            y: toPt.y,
          })
          return {
            ok: true,
            action: 'left_click_drag',
            cursor: { x: toPt.x, y: toPt.y },
            display,
            durationMs: this.now() - startedAt,
          }
        }

        case 'scroll': {
          const display = await this.hostAdapter.getDisplayGeometry()
          let coords: { x: number; y: number } | undefined
          if (action.x !== undefined || action.y !== undefined) {
            if (action.x === undefined || action.y === undefined) {
              return {
                ok: false,
                action: 'scroll',
                error: 'Both x and y coordinates must be provided together.',
                display,
              }
            }
            const pt = this.resolveAndValidatePoint(
              action.x,
              action.y,
              display,
              effectiveSourceDims,
            )
            if (!pt.ok) {
              return {
                ok: false,
                action: 'scroll',
                error: pt.error,
                display,
              }
            }
            coords = { x: pt.x, y: pt.y }
          }
          const amount = Math.max(1, Math.round(action.amount ?? 3))
          await this.hostAdapter.scrollMouse(action.direction, amount, coords)
          const cursor = coords ?? (await this.hostAdapter.getCursorPosition())
          return {
            ok: true,
            action: 'scroll',
            cursor,
            display,
            durationMs: this.now() - startedAt,
          }
        }

        case 'type': {
          await this.hostAdapter.typeText(action.text)
          return {
            ok: true,
            action: 'type',
            message: `Typed ${action.text.length} character(s).`,
            durationMs: this.now() - startedAt,
          }
        }

        case 'key': {
          if (isSyntheticEscapeKey(action.key)) {
            this.escapeMonitor.recordSyntheticEscapeSent(this.now())
          }
          await this.hostAdapter.pressKey(action.key)
          return {
            ok: true,
            action: 'key',
            message: `Pressed key "${action.key}".`,
            durationMs: this.now() - startedAt,
          }
        }

        case 'wait': {
          if (!Number.isFinite(action.durationMs) || action.durationMs < 0) {
            return {
              ok: false,
              action: 'wait',
              error: `Invalid wait duration: ${action.durationMs}ms.`,
            }
          }
          await new Promise<void>((resolve, reject) => {
            const onAbort = () => reject(new Error('EMERGENCY_ESCAPE_ABORT'))
            abortController.signal.addEventListener('abort', onAbort, {
              once: true,
            })
            this.hostAdapter
              .wait(action.durationMs)
              .then(() => {
                abortController.signal.removeEventListener('abort', onAbort)
                resolve()
              })
              .catch(err => {
                abortController.signal.removeEventListener('abort', onAbort)
                reject(err)
              })
          })
          return {
            ok: true,
            action: 'wait',
            durationMs: this.now() - startedAt,
          }
        }

        case 'cursor_position': {
          const cursor = await this.hostAdapter.getCursorPosition()
          return {
            ok: true,
            action: 'cursor_position',
            cursor,
            durationMs: this.now() - startedAt,
          }
        }

        case 'list_windows': {
          const windows = await this.hostAdapter.listWindows()
          return {
            ok: true,
            action: 'list_windows',
            windows,
            durationMs: this.now() - startedAt,
          }
        }

        case 'focus_window': {
          const focusedWindow = await this.hostAdapter.focusWindow({
            windowId: action.windowId,
            title: action.title,
            processName: action.processName,
          })
          if (!focusedWindow) {
            return {
              ok: false,
              action: 'focus_window',
              focusedWindow: null,
              error: 'No matching window found to focus.',
              durationMs: this.now() - startedAt,
            }
          }
          return {
            ok: true,
            action: 'focus_window',
            focusedWindow,
            durationMs: this.now() - startedAt,
          }
        }

        default: {
          const exhaustive: never = action
          return {
            ok: false,
            action: (exhaustive as ComputerUseAction).action,
            error: 'Unsupported Computer Use action.',
          }
        }
      }
    } catch (err) {
      if (this.escapeMonitor.isAborted) {
        return {
          ok: false,
          action: action.action,
          abortedByUser: true,
          error: 'Computer Use aborted by emergency Escape hotkey.',
        }
      }
      return {
        ok: false,
        action: action.action,
        error: err instanceof Error ? err.message : String(err),
      }
    } finally {
      if (this.activeAbortController === abortController) {
        this.activeAbortController = null
      }
      if (ephemeralRelease) {
        ephemeralRelease()
      }
    }
  }
}
