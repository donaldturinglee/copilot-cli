import { spawnSync } from 'child_process'
import { mkdir, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import React, { useRef } from 'react'
import { Box } from '../ink/components/box.js'
import { useInput } from '../ink/hooks/use_input.js'
import type { CommandResultDisplay } from '../types/command.js'
import type { Message } from '../types/message.js'
import { getGlobalConfig, saveGlobalConfig } from '../utilities/config.js'
import { Select } from './custom_select/select.js'
import { Byline } from './design_system/byline.js'
import { KeyboardShortcutHint } from './design_system/keyboard_shortcut_hint.js'
import { Pane } from './design_system/pane.js'
import { ThemedText } from './design_system/themed_text.js'

const COPY_DIR = join(tmpdir(), 'copilot-cli')
const RESPONSE_FILENAME = 'response.md'
const MAX_LOOKBACK = 20

export type ExtractedCodeBlock = {
  code: string
  lang?: string
}

export function extractCodeBlocksFromMarkdown(
  markdown: string,
): ExtractedCodeBlock[] {
  const blocks: ExtractedCodeBlock[] = []
  const fenceRegex = /```([^\n`]*)\n([\s\S]*?)```/g
  let match: RegExpExecArray | null
  while ((match = fenceRegex.exec(markdown)) !== null) {
    const rawLang = (match[1] ?? '').trim().split(/\s+/)[0]
    const code = (match[2] ?? '').replace(/\n$/, '')
    blocks.push({
      code,
      ...(rawLang ? { lang: rawLang } : {}),
    })
  }
  return blocks
}

export function collectRecentAssistantTexts(
  messages: readonly Message[],
): string[] {
  const texts: string[] = []
  for (let i = messages.length - 1; i >= 0 && texts.length < MAX_LOOKBACK; i--) {
    const msg = messages[i]
    if (!msg || msg.type !== 'assistant' || msg.isApiErrorMessage) continue
    const content = msg.message.content
    if (!Array.isArray(content)) continue
    const text = content
      .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
      .map(b => b.text.trim())
      .filter(Boolean)
      .join('\n\n')
    if (text) {
      texts.push(text)
    }
  }
  return texts
}

export function sanitizeCopyExtension(lang?: string): string {
  if (lang) {
    const sanitized = lang.replace(/[^a-zA-Z0-9]/g, '')
    if (sanitized && sanitized.toLowerCase() !== 'plaintext') {
      return `.${sanitized}`
    }
  }
  return '.txt'
}

export async function writeCopiedContentToTempFile(
  text: string,
  filename = RESPONSE_FILENAME,
): Promise<string> {
  await mkdir(COPY_DIR, { recursive: true })
  const filePath = join(COPY_DIR, filename)
  await writeFile(filePath, text, 'utf8')
  return filePath
}

/**
 * Best-effort native OS clipboard + OSC 52 terminal clipboard writer.
 */
export function writeTextToSystemClipboard(text: string): boolean {
  let copied = false
  if (process.stdout.isTTY) {
    try {
      const encoded = Buffer.from(text, 'utf8').toString('base64')
      process.stdout.write(`\x1b]52;c;${encoded}\x07`)
      copied = true
    } catch {
      // ignore OSC 52 write failure
    }
  }

  const candidates: Array<[string, string[]]> =
    process.platform === 'darwin'
      ? [['pbcopy', []]]
      : process.platform === 'win32'
        ? [['clip.exe', []]]
        : [
            ['wl-copy', []],
            ['xclip', ['-selection', 'clipboard']],
            ['xsel', ['--clipboard', '--input']],
            ['clip.exe', []],
          ]

  for (const [cmd, args] of candidates) {
    try {
      const res = spawnSync(cmd, args, {
        input: text,
        encoding: 'utf8',
        stdio: ['pipe', 'ignore', 'ignore'],
        timeout: 1500,
      })
      if (res.status === 0 && !res.error) {
        copied = true
        break
      }
    } catch {
      // try next candidate
    }
  }

  return copied
}

export async function copyTextWithFileFallback(
  text: string,
  filename: string,
  copyToClipboard?: (value: string) => boolean,
): Promise<string> {
  if (copyToClipboard) {
    copyToClipboard(text)
  } else {
    writeTextToSystemClipboard(text)
  }
  const lineCount = text.split('\n').length
  try {
    const filePath = await writeCopiedContentToTempFile(text, filename)
    return `Copied to clipboard (${text.length} characters, ${lineCount} ${lineCount === 1 ? 'line' : 'lines'})\nAlso written to ${filePath}`
  } catch {
    return `Copied to clipboard (${text.length} characters, ${lineCount} ${lineCount === 1 ? 'line' : 'lines'})`
  }
}

function truncatePreviewLine(code: string, maxLen = 58): string {
  const firstNonEmpty =
    code
      .split('\n')
      .map(l => l.trim())
      .find(Boolean) ?? ''
  if (firstNonEmpty.length <= maxLen) return firstNonEmpty || '(empty block)'
  return `${firstNonEmpty.slice(0, maxLen - 1)}\u2026`
}

type CopyPickerSelection = 'full' | 'always' | `block:${number}`

export type CopyPickerProps = {
  fullText: string
  codeBlocks: readonly ExtractedCodeBlock[]
  copyToClipboard?: (value: string) => boolean
  onDone: (
    result?: string,
    options?: { display?: CommandResultDisplay },
  ) => void
}

/**
 * `v1`-parity `/copy` interactive code-block & full-response picker (`<Pane>` + `<Select>`).
 * Supports `1`–`9` instant selection, `Enter` to copy, `w` to write to a file, and `Esc` to cancel.
 */
export function CopyPicker({
  fullText,
  codeBlocks,
  copyToClipboard,
  onDone,
}: CopyPickerProps): React.ReactNode {
  const focusedRef = useRef<CopyPickerSelection>('full')
  const fullLines = fullText.split('\n').length

  const options = [
    {
      label: 'Full response',
      value: 'full' as CopyPickerSelection,
      description: `${fullText.length} chars, ${fullLines} ${fullLines === 1 ? 'line' : 'lines'}`,
    },
    ...codeBlocks.map((block, index) => {
      const lines = block.code.split('\n').length
      return {
        label: truncatePreviewLine(block.code),
        value: `block:${index}` as CopyPickerSelection,
        description:
          [block.lang, `${lines} ${lines === 1 ? 'line' : 'lines'}`]
            .filter(Boolean)
            .join(', ') || undefined,
      }
    }),
    {
      label: 'Always copy full response',
      value: 'always' as CopyPickerSelection,
      description: 'Skip this picker in the future (revert via /config)',
    },
  ]

  const resolveContent = (
    sel: CopyPickerSelection,
  ): { text: string; filename: string } => {
    if (sel === 'full' || sel === 'always') {
      return { text: fullText, filename: RESPONSE_FILENAME }
    }
    const idx = Number.parseInt(sel.slice('block:'.length), 10)
    const block = codeBlocks[idx] ?? codeBlocks[0]!
    return {
      text: block.code,
      filename: `copy-${idx + 1}${sanitizeCopyExtension(block.lang)}`,
    }
  }

  useInput((input, key, event) => {
    if (input === 'w' && !key.ctrl && !key.meta) {
      const content = resolveContent(focusedRef.current)
      event.stopImmediatePropagation()
      void writeCopiedContentToTempFile(content.text, content.filename)
        .then(filePath => {
          onDone(`Written to ${filePath}`)
        })
        .catch(err => {
          onDone(
            `Failed to write file: ${err instanceof Error ? err.message : String(err)}`,
          )
        })
    }
  })

  return (
    <Pane>
      <Box flexDirection="column" gap={1}>
        <ThemedText dimColor>Select content to copy:</ThemedText>
        <Select<CopyPickerSelection>
          options={options}
          hideIndexes={false}
          onFocus={val => {
            focusedRef.current = val
          }}
          onChange={selected => {
            const content = resolveContent(selected)
            if (selected === 'always' && !getGlobalConfig().copyFullResponse) {
              saveGlobalConfig(c => ({ ...c, copyFullResponse: true }))
            }
            void copyTextWithFileFallback(
              content.text,
              content.filename,
              copyToClipboard,
            ).then(summary => {
              onDone(
                selected === 'always'
                  ? `${summary}\nPreference saved. Use /config to change Always copy full response.`
                  : summary,
              )
            })
          }}
          onCancel={() => onDone('Copy cancelled', { display: 'system' })}
        />
        <Byline>
          <KeyboardShortcutHint shortcut="enter" action="copy" />
          <KeyboardShortcutHint shortcut="w" action="write to file" />
          <KeyboardShortcutHint shortcut="esc" action="cancel" />
        </Byline>
      </Box>
    </Pane>
  )
}
