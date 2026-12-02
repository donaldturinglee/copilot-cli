import type { ReplBridgeHandle } from './repl_bridge.js'
import { toCompatSessionId } from './session_id_compat.js'

let activeHandle: ReplBridgeHandle | null = null

export function setReplBridgeHandle(handle: ReplBridgeHandle | null): void {
  activeHandle = handle
}

export function getReplBridgeHandle(): ReplBridgeHandle | null {
  return activeHandle
}

export function getSelfBridgeCompatId(): string | undefined {
  return activeHandle ? toCompatSessionId(activeHandle.bridgeSessionId) : undefined
}
