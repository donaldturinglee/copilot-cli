export const DEFAULT_VOICE_KEYTERMS: readonly string[] = [
  'Copilot CLI',
  'Claude',
  'TypeScript',
  'JSON',
  'MCP',
  'worktree',
  'ultraplan',
  'teleport',
]

export function buildVoiceKeyterms(extra?: readonly string[]): string[] {
  const seen = new Set<string>(DEFAULT_VOICE_KEYTERMS)
  if (extra) {
    for (const term of extra) {
      const trimmed = term.trim()
      if (trimmed) seen.add(trimmed)
    }
  }
  return [...seen].slice(0, 50)
}
