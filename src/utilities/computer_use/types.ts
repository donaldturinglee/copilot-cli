export type ComputerUseScrollDirection = 'up' | 'down' | 'left' | 'right'

export type ComputerUseMouseButton = 'left' | 'right' | 'middle'

export type ComputerUseRiskLevel = 'low' | 'medium' | 'high'

export type DisplayGeometry = {
  width: number
  height: number
  scaleFactor?: number
  offsetX?: number
  offsetY?: number
  displayId?: number
}

export type WindowInfo = {
  id: string
  title: string
  appName?: string
  pid?: number
  bounds?: {
    x: number
    y: number
    width: number
    height: number
  }
  focused?: boolean
}

export type ComputerUseAction =
  | {
      action: 'screenshot'
      displayId?: number
    }
  | {
      action: 'mouse_move'
      x: number
      y: number
    }
  | {
      action: 'left_click'
      x?: number
      y?: number
    }
  | {
      action: 'right_click'
      x?: number
      y?: number
    }
  | {
      action: 'middle_click'
      x?: number
      y?: number
    }
  | {
      action: 'double_click'
      x?: number
      y?: number
    }
  | {
      action: 'triple_click'
      x?: number
      y?: number
    }
  | {
      action: 'left_click_drag'
      startX?: number
      startY?: number
      x: number
      y: number
    }
  | {
      action: 'scroll'
      x?: number
      y?: number
      direction: ComputerUseScrollDirection
      amount?: number
    }
  | {
      action: 'type'
      text: string
    }
  | {
      action: 'key'
      key: string
    }
  | {
      action: 'wait'
      durationMs: number
    }
  | {
      action: 'cursor_position'
    }
  | {
      action: 'list_windows'
    }
  | {
      action: 'focus_window'
      windowId?: string | number
      title?: string
      processName?: string
    }

export type ComputerUseActionKind = ComputerUseAction['action']

export type ComputerUseActionResult = {
  ok: boolean
  action: ComputerUseActionKind
  message?: string
  error?: string
  screenshotBase64?: string
  mediaType?: 'image/png' | 'image/jpeg'
  display?: DisplayGeometry
  cursor?: { x: number; y: number }
  windows?: WindowInfo[]
  focusedWindow?: WindowInfo | null
  abortedByUser?: boolean
  durationMs?: number
}

export interface ComputerUseHostAdapter {
  readonly platform: NodeJS.Platform | 'mock'
  getDisplayGeometry(displayId?: number): Promise<DisplayGeometry>
  captureScreenshot(displayId?: number): Promise<{
    buffer: Buffer
    mediaType: 'image/png'
    display: DisplayGeometry
  }>
  getCursorPosition(): Promise<{ x: number; y: number }>
  moveMouse(x: number, y: number): Promise<void>
  clickMouse(
    button: ComputerUseMouseButton,
    clickCount?: 1 | 2 | 3,
    coords?: { x: number; y: number },
  ): Promise<void>
  dragMouse(
    from: { x: number; y: number },
    to: { x: number; y: number },
  ): Promise<void>
  scrollMouse(
    direction: ComputerUseScrollDirection,
    amount: number,
    coords?: { x: number; y: number },
  ): Promise<void>
  typeText(text: string): Promise<void>
  pressKey(key: string): Promise<void>
  wait(durationMs: number): Promise<void>
  listWindows(): Promise<WindowInfo[]>
  focusWindow(target: {
    windowId?: string | number
    title?: string
    processName?: string
  }): Promise<WindowInfo | null>
}

export function classifyComputerUseRisk(
  action: ComputerUseAction | ComputerUseActionKind,
): ComputerUseRiskLevel {
  const kind = typeof action === 'string' ? action : action.action
  switch (kind) {
    case 'screenshot':
    case 'cursor_position':
    case 'list_windows':
    case 'wait':
      return 'low'
    case 'mouse_move':
    case 'scroll':
    case 'focus_window':
      return 'medium'
    case 'left_click':
    case 'right_click':
    case 'middle_click':
    case 'double_click':
    case 'triple_click':
    case 'left_click_drag':
    case 'type':
    case 'key':
      return 'high'
  }
}

export function describeComputerUseAction(action: ComputerUseAction): {
  label: string
  targetSummary: string
  risk: ComputerUseRiskLevel
} {
  const risk = classifyComputerUseRisk(action)
  switch (action.action) {
    case 'screenshot':
      return {
        label: 'Capture Screenshot',
        targetSummary:
          action.displayId !== undefined
            ? `Display #${action.displayId}`
            : 'Primary display',
        risk,
      }
    case 'mouse_move':
      return {
        label: 'Move Mouse',
        targetSummary: `(${action.x}, ${action.y})`,
        risk,
      }
    case 'left_click':
      return {
        label: 'Left Click',
        targetSummary:
          action.x !== undefined && action.y !== undefined
            ? `(${action.x}, ${action.y})`
            : 'Current cursor position',
        risk,
      }
    case 'right_click':
      return {
        label: 'Right Click',
        targetSummary:
          action.x !== undefined && action.y !== undefined
            ? `(${action.x}, ${action.y})`
            : 'Current cursor position',
        risk,
      }
    case 'middle_click':
      return {
        label: 'Middle Click',
        targetSummary:
          action.x !== undefined && action.y !== undefined
            ? `(${action.x}, ${action.y})`
            : 'Current cursor position',
        risk,
      }
    case 'double_click':
      return {
        label: 'Double Click',
        targetSummary:
          action.x !== undefined && action.y !== undefined
            ? `(${action.x}, ${action.y})`
            : 'Current cursor position',
        risk,
      }
    case 'triple_click':
      return {
        label: 'Triple Click',
        targetSummary:
          action.x !== undefined && action.y !== undefined
            ? `(${action.x}, ${action.y})`
            : 'Current cursor position',
        risk,
      }
    case 'left_click_drag':
      return {
        label: 'Click & Drag',
        targetSummary:
          action.startX !== undefined && action.startY !== undefined
            ? `(${action.startX}, ${action.startY}) → (${action.x}, ${action.y})`
            : `Cursor → (${action.x}, ${action.y})`,
        risk,
      }
    case 'scroll':
      return {
        label: 'Scroll',
        targetSummary: `${action.direction} ×${action.amount ?? 3}${
          action.x !== undefined && action.y !== undefined
            ? ` at (${action.x}, ${action.y})`
            : ''
        }`,
        risk,
      }
    case 'type': {
      const preview =
        action.text.length > 60 ? `${action.text.slice(0, 57)}...` : action.text
      return {
        label: 'Type Text',
        targetSummary: JSON.stringify(preview),
        risk,
      }
    }
    case 'key':
      return {
        label: 'Press Key',
        targetSummary: action.key,
        risk,
      }
    case 'wait':
      return {
        label: 'Wait',
        targetSummary: `${action.durationMs}ms`,
        risk,
      }
    case 'cursor_position':
      return {
        label: 'Read Cursor Position',
        targetSummary: 'Active pointer coordinates',
        risk,
      }
    case 'list_windows':
      return {
        label: 'List Windows',
        targetSummary: 'Visible desktop windows',
        risk,
      }
    case 'focus_window': {
      const parts: string[] = []
      if (action.title) parts.push(`title="${action.title}"`)
      if (action.processName) parts.push(`app="${action.processName}"`)
      if (action.windowId !== undefined) parts.push(`id=${action.windowId}`)
      return {
        label: 'Focus Window',
        targetSummary: parts.length > 0 ? parts.join(', ') : 'Target window',
        risk,
      }
    }
  }
}

function readOptionalCoordPair(
  input: Record<string, unknown>,
  xKey = 'x',
  yKey = 'y',
  tupleKey = 'coordinate',
): { x?: number; y?: number } {
  if (typeof input[xKey] === 'number' && typeof input[yKey] === 'number') {
    return { x: input[xKey] as number, y: input[yKey] as number }
  }
  const tuple = input[tupleKey]
  if (
    Array.isArray(tuple) &&
    tuple.length >= 2 &&
    typeof tuple[0] === 'number' &&
    typeof tuple[1] === 'number'
  ) {
    return { x: tuple[0], y: tuple[1] }
  }
  return {}
}

/**
 * Parses a raw tool input dictionary into a strongly-typed `ComputerUseAction`,
 * supporting both direct `{ x, y }` properties and `[x, y]` coordinate tuples.
 */
export function parseComputerUseActionInput(
  input: Record<string, unknown>,
): ComputerUseAction | null {
  const rawAction = input['action']
  if (typeof rawAction !== 'string') return null

  switch (rawAction) {
    case 'screenshot':
      return {
        action: 'screenshot',
        ...(typeof input['displayId'] === 'number'
          ? { displayId: input['displayId'] }
          : {}),
      }
    case 'mouse_move': {
      const { x, y } = readOptionalCoordPair(input)
      if (x === undefined || y === undefined) return null
      return { action: 'mouse_move', x, y }
    }
    case 'left_click':
    case 'right_click':
    case 'middle_click':
    case 'double_click':
    case 'triple_click': {
      const { x, y } = readOptionalCoordPair(input)
      return {
        action: rawAction,
        ...(x !== undefined && y !== undefined ? { x, y } : {}),
      }
    }
    case 'left_click_drag': {
      const { x, y } = readOptionalCoordPair(input)
      if (x === undefined || y === undefined) return null
      const start = readOptionalCoordPair(
        input,
        'startX',
        'startY',
        'start_coordinate',
      )
      return {
        action: 'left_click_drag',
        x,
        y,
        ...(start.x !== undefined && start.y !== undefined
          ? { startX: start.x, startY: start.y }
          : {}),
      }
    }
    case 'scroll': {
      const { x, y } = readOptionalCoordPair(input)
      const dirRaw = input['direction'] ?? input['scroll_direction']
      const direction: ComputerUseScrollDirection =
        dirRaw === 'up' ||
        dirRaw === 'down' ||
        dirRaw === 'left' ||
        dirRaw === 'right'
          ? dirRaw
          : 'down'
      const amtRaw = input['amount'] ?? input['scroll_amount']
      const amount = typeof amtRaw === 'number' ? amtRaw : undefined
      return {
        action: 'scroll',
        direction,
        ...(amount !== undefined ? { amount } : {}),
        ...(x !== undefined && y !== undefined ? { x, y } : {}),
      }
    }
    case 'type':
      return {
        action: 'type',
        text: typeof input['text'] === 'string' ? input['text'] : '',
      }
    case 'key':
      return {
        action: 'key',
        key:
          typeof input['key'] === 'string'
            ? input['key']
            : typeof input['text'] === 'string'
              ? input['text']
              : '',
      }
    case 'wait': {
      const dur =
        typeof input['durationMs'] === 'number'
          ? input['durationMs']
          : typeof input['duration'] === 'number'
            ? input['duration'] * 1000
            : 500
      return { action: 'wait', durationMs: dur }
    }
    case 'cursor_position':
      return { action: 'cursor_position' }
    case 'list_windows':
      return { action: 'list_windows' }
    case 'focus_window':
      return {
        action: 'focus_window',
        ...(typeof input['windowId'] === 'string' ||
        typeof input['windowId'] === 'number'
          ? { windowId: input['windowId'] }
          : {}),
        ...(typeof input['title'] === 'string'
          ? { title: input['title'] }
          : {}),
        ...(typeof input['processName'] === 'string'
          ? { processName: input['processName'] }
          : {}),
      }
    default:
      return null
  }
}
