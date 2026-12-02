import { useEffect, useRef, useState } from 'react'
import {
  type DetectedIdeInfo,
  IdeBridgeClient,
  type IdeAtMentionEvent,
  type IdeSelectionEvent,
} from '../utilities/ide.js'

export function useIdeIntegration(targetIde: DetectedIdeInfo | null): {
  connected: boolean
  selection: IdeSelectionEvent | null
  lastMention: IdeAtMentionEvent | null
  openDiff: (args: {
    oldFilePath: string
    newFilePath: string
    newFileContents: string
  }) => Promise<unknown>
} {
  const [connected, setConnected] = useState(false)
  const [selection, setSelection] = useState<IdeSelectionEvent | null>(null)
  const [lastMention, setLastMention] = useState<IdeAtMentionEvent | null>(null)
  const clientRef = useRef<IdeBridgeClient | null>(null)

  useEffect(() => {
    if (!targetIde) {
      setConnected(false)
      return
    }
    const client = new IdeBridgeClient(targetIde, {
      onSelectionChanged: sel => setSelection(sel),
      onAtMentioned: mention => setLastMention(mention),
      onDisconnect: () => setConnected(false),
    })
    clientRef.current = client
    void client.connect().then(ok => setConnected(ok))
    return () => {
      client.disconnect()
      clientRef.current = null
      setConnected(false)
    }
  }, [targetIde?.url, targetIde?.authToken])

  return {
    connected,
    selection,
    lastMention,
    openDiff: async args => {
      if (!clientRef.current) return null
      return clientRef.current.openDiff(args)
    },
  }
}
