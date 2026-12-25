function getMacroVersion(): string {
  const macroGlobal = (
    globalThis as unknown as { MACRO?: { VERSION?: string } }
  ).MACRO
  return macroGlobal?.VERSION ?? '0.0.1'
}

export function getCopilotCliUserAgent(): string {
  return `copilot-cli/${getMacroVersion()}`
}

export const getClaudeCodeUserAgent = getCopilotCliUserAgent
