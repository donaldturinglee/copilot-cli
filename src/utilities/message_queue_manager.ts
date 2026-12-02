import { getSessionId } from '../bootstrap/state.js'
import type { QueueOperation, QueueOperationMessage } from '../types/message_queue_types.js'
import type {
  QueuedCommand,
  QueuePriority,
} from '../types/text_input_types.js'
import { recordQueueOperation } from './session_storage.js'
import { createSignal } from './signal.js'

export type QueuedPromptItem = {
  id: string
  text: string
  createdAt: number
  mode: 'prompt' | 'bash' | 'command' | 'task-notification'
}

export type QueueListener = (items: readonly QueuedPromptItem[]) => void

/**
 * Deterministic FIFO queue for user inputs submitted while an assistant turn
 * is actively streaming.
 */
export class MessageQueueManager {
  private items: QueuedPromptItem[] = []
  private readonly listeners = new Set<QueueListener>()
  private seq = 0

  enqueue(
    text: string,
    mode: QueuedPromptItem['mode'] = 'prompt',
  ): QueuedPromptItem {
    const item: QueuedPromptItem = {
      id: `q-${++this.seq}-${Date.now()}`,
      text,
      createdAt: Date.now(),
      mode,
    }
    this.items = [...this.items, item]
    this.emit()
    return item
  }

  dequeue(): QueuedPromptItem | undefined {
    if (this.items.length === 0) return undefined
    const [head, ...rest] = this.items
    this.items = rest
    this.emit()
    return head
  }

  peek(): QueuedPromptItem | undefined {
    return this.items[0]
  }

  remove(id: string): boolean {
    const next = this.items.filter(i => i.id !== id)
    if (next.length === this.items.length) return false
    this.items = next
    this.emit()
    return true
  }

  clear(): void {
    if (this.items.length === 0) return
    this.items = []
    this.emit()
  }

  getAll(): readonly QueuedPromptItem[] {
    return this.items
  }

  size(): number {
    return this.items.length
  }

  subscribe(listener: QueueListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener(this.items)
    }
  }
}

const defaultQueue = new MessageQueueManager()

/**
 * Returns the shared default prompt queue instance.
 */
export function getDefaultMessageQueue(): MessageQueueManager {
  return defaultQueue
}

// ============================================================================
// Module-level priority command & task-notification queue
// Priority order: 'now' (0) > 'next' (1) > 'later' (2).
// ============================================================================

const PRIORITY_ORDER: Record<QueuePriority, number> = {
  now: 0,
  next: 1,
  later: 2,
}

const commandQueue: QueuedCommand[] = []
let commandQueueSnapshot: readonly QueuedCommand[] = Object.freeze([])
const commandQueueChanged = createSignal()

function logQueueOp(operation: QueueOperation, content?: string): void {
  try {
    const sessionId = getSessionId()
    const entry: QueueOperationMessage = {
      type: 'queue-operation',
      operation,
      timestamp: new Date().toISOString(),
      sessionId,
      ...(content !== undefined ? { content } : {}),
    }
    void recordQueueOperation(entry)
  } catch {
    // Session storage may be uninitialized in isolated unit tests.
  }
}

function notifyCommandQueueSubscribers(): void {
  commandQueueSnapshot = Object.freeze([...commandQueue])
  commandQueueChanged.emit()
}

/**
 * Subscribes to module-level command queue changes (`useSyncExternalStore` compatible).
 */
export const subscribeToCommandQueue = commandQueueChanged.subscribe

/**
 * Returns a frozen snapshot of the module-level command queue.
 */
export function getCommandQueueSnapshot(): readonly QueuedCommand[] {
  return commandQueueSnapshot
}

/**
 * Returns a shallow copy of all queued commands.
 */
export function getCommandQueue(): QueuedCommand[] {
  return [...commandQueue]
}

/**
 * Returns the number of commands currently queued.
 */
export function getCommandQueueLength(): number {
  return commandQueue.length
}

/**
 * Returns true if at least one command or notification is queued.
 */
export function hasCommandsInQueue(): boolean {
  return commandQueue.length > 0
}

/**
 * Re-notifies subscribers when commands remain in the queue.
 */
export function recheckCommandQueue(): void {
  if (commandQueue.length > 0) {
    notifyCommandQueueSubscribers()
  }
}

/**
 * Enqueues a command (defaults priority to `'next'`).
 */
export function enqueue(command: QueuedCommand): void {
  commandQueue.push({ ...command, priority: command.priority ?? 'next' })
  notifyCommandQueueSubscribers()
  logQueueOp(
    'enqueue',
    typeof command.value === 'string' ? command.value : undefined,
  )
}

/**
 * Enqueues a background task or teammate notification (defaults priority to
 * `'later'` so interactive user input is never starved).
 */
export function enqueuePendingNotification(command: QueuedCommand): void {
  commandQueue.push({ ...command, priority: command.priority ?? 'later' })
  notifyCommandQueueSubscribers()
  logQueueOp(
    'enqueue',
    typeof command.value === 'string' ? command.value : undefined,
  )
}

/**
 * Removes and returns the highest-priority command matching optional `filter`.
 */
export function dequeue(
  filter?: (cmd: QueuedCommand) => boolean,
): QueuedCommand | undefined {
  if (commandQueue.length === 0) {
    return undefined
  }
  let bestIdx = -1
  let bestPriority = Infinity
  for (let i = 0; i < commandQueue.length; i++) {
    const cmd = commandQueue[i]!
    if (filter && !filter(cmd)) continue
    const priority = PRIORITY_ORDER[cmd.priority ?? 'next']
    if (priority < bestPriority) {
      bestIdx = i
      bestPriority = priority
    }
  }
  if (bestIdx === -1) return undefined
  const [dequeued] = commandQueue.splice(bestIdx, 1)
  notifyCommandQueueSubscribers()
  logQueueOp('dequeue')
  return dequeued
}

/**
 * Removes and returns all queued commands in queue order.
 */
export function dequeueAll(): QueuedCommand[] {
  if (commandQueue.length === 0) {
    return []
  }
  const drained = [...commandQueue]
  commandQueue.length = 0
  notifyCommandQueueSubscribers()
  for (let i = 0; i < drained.length; i++) {
    logQueueOp('dequeue')
  }
  return drained
}

/**
 * Removes and returns all queued commands matching `predicate` in queue order.
 */
export function dequeueAllMatching(
  predicate: (cmd: QueuedCommand) => boolean,
): QueuedCommand[] {
  const removed: QueuedCommand[] = []
  for (let i = commandQueue.length - 1; i >= 0; i--) {
    const cmd = commandQueue[i]!
    if (predicate(cmd)) {
      removed.unshift(cmd)
      commandQueue.splice(i, 1)
    }
  }
  if (removed.length > 0) {
    notifyCommandQueueSubscribers()
    for (let i = 0; i < removed.length; i++) {
      logQueueOp('dequeue')
    }
  }
  return removed
}

/**
 * Peeks at the highest-priority command matching optional `filter` without removing it.
 */
export function peek(
  filter?: (cmd: QueuedCommand) => boolean,
): QueuedCommand | undefined {
  if (commandQueue.length === 0) {
    return undefined
  }
  let bestIdx = -1
  let bestPriority = Infinity
  for (let i = 0; i < commandQueue.length; i++) {
    const cmd = commandQueue[i]!
    if (filter && !filter(cmd)) continue
    const priority = PRIORITY_ORDER[cmd.priority ?? 'next']
    if (priority < bestPriority) {
      bestIdx = i
      bestPriority = priority
    }
  }
  return bestIdx === -1 ? undefined : commandQueue[bestIdx]
}

/**
 * Clears all queued commands and notifies subscribers.
 */
export function clearCommandQueue(): void {
  if (commandQueue.length === 0) return
  commandQueue.length = 0
  notifyCommandQueueSubscribers()
}

/**
 * Resets the command queue without logging operations (test teardown helper).
 */
export function resetCommandQueue(): void {
  commandQueue.length = 0
  commandQueueSnapshot = Object.freeze([])
}

/**
 * Returns queued commands at or above `maxPriority` without removing them.
 */
export function getCommandsByMaxPriority(
  maxPriority: QueuePriority,
): QueuedCommand[] {
  const threshold = PRIORITY_ORDER[maxPriority]
  return commandQueue.filter(
    cmd => PRIORITY_ORDER[cmd.priority ?? 'next'] <= threshold,
  )
}

/**
 * Returns true if `cmd` is an unescaped slash command intended for local routing.
 */
export function isSlashCommand(cmd: QueuedCommand): boolean {
  return (
    typeof cmd.value === 'string' &&
    cmd.value.trim().startsWith('/') &&
    !cmd.skipSlashCommands
  )
}

export const subscribeToPendingNotifications = subscribeToCommandQueue
export const getPendingNotificationsSnapshot = getCommandQueueSnapshot
export const hasPendingNotifications = hasCommandsInQueue
export const getPendingNotificationsCount = getCommandQueueLength
export const recheckPendingNotifications = recheckCommandQueue
export const dequeuePendingNotification = dequeue
export const resetPendingNotifications = resetCommandQueue
export const clearPendingNotifications = clearCommandQueue
