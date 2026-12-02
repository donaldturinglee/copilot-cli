export {
  CHROME_NATIVE_HOST_NAME,
  CHROMIUM_BROWSER_NAMES,
  type ChromiumBrowser,
  CLAUDE_IN_CHROME_MCP_SERVER_NAME,
} from './common.js'
export {
  encodeNativeMessage,
  MAX_INBOUND_NATIVE_MESSAGE_BYTES,
  MAX_OUTBOUND_NATIVE_MESSAGE_BYTES,
  NativeMessageDecoder,
} from './framing.js'
export {
  buildClaudeInChromeMcpConfig,
  isClaudeInChromeEnabled,
} from './mcp_bridge.js'
export {
  type NativeHostBridgeOptions,
  startChromeNativeMessagingLoop,
} from './native_host.js'
export {
  ensureChromeSocketDirectory,
  getDefaultChromeSocketDir,
  getSocketFilePathForPid,
  type PidAliveChecker,
  reapDeadPidSockets,
} from './socket_dir.js'
