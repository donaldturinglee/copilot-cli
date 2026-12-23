import { useCallback, useEffect, useMemo, useState } from 'react'
import type { IdeBridgeClient, IdeSelectionEvent } from '../utilities/ide.js'

export type IdeLineRange = {
  startLine: number
  endLine: number
}

export type UseIdeSelectionOptions = {
  client?: IdeBridgeClient | null
  pollIntervalMs?: number
  subscribe?: (
    listener: (selection: IdeSelectionEvent | null) => void,
  ) => () => void
  maxAttachmentChars?: number
}

type SelectionListener = (selection: IdeSelectionEvent | null) => void

let latestIdeSelection: IdeSelectionEvent | null = null
const selectionListeners = new Set<SelectionListener>()

export function publishIdeSelection(selection: IdeSelectionEvent | null): void {
  latestIdeSelection = selection
  for (const listener of selectionListeners) {
    listener(selection)
  }
}

export function getLatestIdeSelection(): IdeSelectionEvent | null {
  return latestIdeSelection
}

export function subscribeIdeSelection(listener: SelectionListener): () => void {
  selectionListeners.add(listener)
  return () => {
    selectionListeners.delete(listener)
  }
}

export function resetIdeSelectionBusForTests(): void {
  latestIdeSelection = null
  selectionListeners.clear()
}

export function formatIdeSelectionAttachment(
  selection: IdeSelectionEvent | null | undefined,
  options?: { maxChars?: number },
): string {
  if (!selection || !selection.filePath.trim()) {
    return ''
  }

  const filePath = selection.filePath.trim()
  const hasStart =
    typeof selection.startLine === 'number' &&
    Number.isFinite(selection.startLine)
  const hasEnd =
    typeof selection.endLine === 'number' && Number.isFinite(selection.endLine)

  let linesAttr = ''
  if (hasStart && hasEnd) {
    linesAttr =
      selection.startLine === selection.endLine
        ? ` lines="${selection.startLine}"`
        : ` lines="${selection.startLine}-${selection.endLine}"`
  } else if (hasStart) {
    linesAttr = ` lines="${selection.startLine}"`
  }

  const rawText = selection.text ?? ''
  if (!rawText.trim()) {
    return `<ide_selection file="${filePath}"${linesAttr} />`
  }

  const maxChars = options?.maxChars ?? 8_000
  const snippet =
    rawText.length > maxChars
      ? `${rawText.slice(0, maxChars)}\n… [truncated ${rawText.length - maxChars} chars]`
      : rawText

  return `<ide_selection file="${filePath}"${linesAttr}>\n${snippet}\n</ide_selection>`
}

function parseRpcSelectionPayload(payload: unknown): IdeSelectionEvent | null {
  if (!payload || typeof payload !== 'object') return null
  const rec = payload as Record<string, unknown>
  if (typeof rec['filePath'] !== 'string' || !rec['filePath'].trim()) {
    return null
  }
  return {
    filePath: rec['filePath'],
    text: typeof rec['text'] === 'string' ? rec['text'] : '',
    ...(typeof rec['startLine'] === 'number'
      ? { startLine: rec['startLine'] }
      : {}),
    ...(typeof rec['endLine'] === 'number' ? { endLine: rec['endLine'] } : {}),
  }
}

export function useIdeSelection(
  initial: IdeSelectionEvent | null = null,
  options?: UseIdeSelectionOptions,
) {
  const [selection, setSelection] = useState<IdeSelectionEvent | null>(
    initial ?? latestIdeSelection,
  )

  const clearSelection = useCallback(() => {
    setSelection(null)
  }, [])

  useEffect(() => {
    const sub = options?.subscribe ?? subscribeIdeSelection
    return sub(next => {
      setSelection(next)
    })
  }, [options?.subscribe])

  const client = options?.client ?? null
  const pollIntervalMs = options?.pollIntervalMs ?? 0

  useEffect(() => {
    if (!client || pollIntervalMs <= 0) return
    let cancelled = false

    const pollOnce = async () => {
      if (cancelled || !client.isConnected()) return
      try {
        const res = await client.callRpc('getCurrentSelection', {})
        if (cancelled) return
        const parsed = parseRpcSelectionPayload(res)
        if (parsed) {
          setSelection(parsed)
        }
      } catch {
        // Ignore transient RPC polling failures when editor method is unsupported
      }
    }

    const timer = setInterval(() => {
      void pollOnce()
    }, pollIntervalMs)
    timer.unref?.()

    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [client, pollIntervalMs])

  const filePath = selection?.filePath ?? null

  const lineRange = useMemo<IdeLineRange | null>(() => {
    if (!selection) return null
    if (typeof selection.startLine === 'number') {
      return {
        startLine: selection.startLine,
        endLine:
          typeof selection.endLine === 'number'
            ? selection.endLine
            : selection.startLine,
      }
    }
    return null
  }, [selection])

  const selectedText = selection?.text ?? ''

  const formattedAttachment = useMemo(() => {
    const formatted = formatIdeSelectionAttachment(selection, {
      maxChars: options?.maxAttachmentChars,
    })
    return formatted || null
  }, [selection, options?.maxAttachmentChars])

  return {
    selection,
    setSelection,
    filePath,
    lineRange,
    selectedText,
    formattedAttachment,
    clearSelection,
  }
}
