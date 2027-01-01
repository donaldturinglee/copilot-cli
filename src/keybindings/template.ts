import { DEFAULT_BINDINGS } from './default_bindings.js'
import { NON_REBINDABLE } from './reserved_shortcuts.js'
import type { KeybindingBlock, KeybindingConfigFile } from './types.js'

export function createKeybindingsTemplate(): KeybindingConfigFile {
  const nonRebindableKeys = new Set(
    NON_REBINDABLE.map(r => r.key.toLowerCase()),
  )
  const blocks: KeybindingBlock[] = []
  for (const block of DEFAULT_BINDINGS) {
    const filtered: Record<string, string | null> = {}
    for (const [key, action] of Object.entries(block.bindings)) {
      if (nonRebindableKeys.has(key.toLowerCase())) continue
      filtered[key] = action
    }
    if (Object.keys(filtered).length > 0) {
      blocks.push({
        context: block.context,
        bindings: filtered,
      })
    }
  }
  return {
    $schema: 'https://copilot-cli.dev/schemas/keybindings.json',
    bindings: blocks,
  }
}

export function formatKeybindingsTemplateJson(): string {
  return JSON.stringify(createKeybindingsTemplate(), null, 2) + '\n'
}
