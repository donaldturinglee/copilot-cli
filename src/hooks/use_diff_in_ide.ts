import { useCallback } from 'react'
import type { IdeBridgeClient } from '../utilities/ide.js'

export function useDiffInIde(client: IdeBridgeClient | null) {
  return useCallback(
    async (filePath: string, newContents: string): Promise<boolean> => {
      if (!client || !client.isConnected()) return false
      await client.openDiff({
        oldFilePath: filePath,
        newFilePath: filePath,
        newFileContents: newContents,
      })
      return true
    },
    [client],
  )
}
