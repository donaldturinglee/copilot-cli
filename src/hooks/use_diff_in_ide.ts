import { useCallback, useMemo, useState } from 'react'
import type { IdeBridgeClient } from '../utilities/ide.js'

export type OpenDiffSafeResult = {
  opened: boolean
  connected: boolean
  error?: string
}

export async function openDiffInIdeSafe(
  client: IdeBridgeClient | null,
  args: {
    filePath: string
    newContents: string
    oldFilePath?: string
    tabName?: string
  },
): Promise<OpenDiffSafeResult> {
  if (!client || !client.isConnected()) {
    return {
      opened: false,
      connected: false,
      error: 'IDE bridge is not connected',
    }
  }
  try {
    await client.openDiff({
      oldFilePath: args.oldFilePath ?? args.filePath,
      newFilePath: args.filePath,
      newFileContents: args.newContents,
      ...(args.tabName ? { tabName: args.tabName } : {}),
    })
    return { opened: true, connected: true }
  } catch (err) {
    return {
      opened: false,
      connected: client.isConnected(),
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

export type DiffInIdeFn = ((
  filePath: string,
  newContents: string,
  tabName?: string,
) => Promise<boolean>) & {
  isConnected: boolean
  lastError: string | null
  openDiff: (
    filePath: string,
    newContents: string,
    tabName?: string,
  ) => Promise<boolean>
  closeAllDiffTabs: () => Promise<boolean>
}

export function useDiffInIde(client: IdeBridgeClient | null): DiffInIdeFn {
  const [lastError, setLastError] = useState<string | null>(null)

  const openDiff = useCallback(
    async (
      filePath: string,
      newContents: string,
      tabName?: string,
    ): Promise<boolean> => {
      const result = await openDiffInIdeSafe(client, {
        filePath,
        newContents,
        tabName,
      })
      if (!result.opened) {
        setLastError(result.error ?? 'Failed to open diff in IDE')
        return false
      }
      setLastError(null)
      return true
    },
    [client],
  )

  const closeAllDiffTabs = useCallback(async (): Promise<boolean> => {
    if (!client || !client.isConnected()) {
      setLastError('IDE bridge is not connected')
      return false
    }
    try {
      await client.closeAllDiffTabs()
      setLastError(null)
      return true
    } catch (err) {
      setLastError(err instanceof Error ? err.message : String(err))
      return false
    }
  }, [client])

  const isConnected = Boolean(client?.isConnected())

  return useMemo(() => {
    const callable = (
      filePath: string,
      newContents: string,
      tabName?: string,
    ): Promise<boolean> => openDiff(filePath, newContents, tabName)

    return Object.assign(callable, {
      isConnected,
      lastError,
      openDiff,
      closeAllDiffTabs,
    })
  }, [openDiff, closeAllDiffTabs, isConnected, lastError])
}
