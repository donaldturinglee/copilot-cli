export const CLAUDE_IN_CHROME_MCP_SERVER_NAME = 'claude-in-chrome'
export const CHROME_NATIVE_HOST_NAME = 'com.anthropic.claude_code_browser_extension'

export type ChromiumBrowser = 'chrome' | 'brave' | 'arc' | 'chromium' | 'edge'

export const CHROMIUM_BROWSER_NAMES: Record<ChromiumBrowser, string> = {
  chrome: 'Google Chrome',
  brave: 'Brave',
  arc: 'Arc',
  chromium: 'Chromium',
  edge: 'Microsoft Edge',
}
