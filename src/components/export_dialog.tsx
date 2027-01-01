import { writeFileSync } from 'fs'
import { resolve } from 'path'
import React, { useState } from 'react'
import { useTerminalSize } from '../hooks/use_terminal_size.js'
import { Box } from '../ink/components/box.js'
import type { Message } from '../types/message.js'
import { renderAnsiToPng } from '../utilities/ansi_to_png.js'
import { renderAnsiToSvg } from '../utilities/ansi_to_svg.js'
import { getCwd } from '../utilities/cwd.js'
import { renderTranscriptMarkdown } from '../utilities/export_renderer.js'
import { writeTextToSystemClipboard } from './copy_picker.js'
import { Select } from './custom_select/select.js'
import { Byline } from './design_system/byline.js'
import { Dialog } from './design_system/dialog.js'
import { KeyboardShortcutHint } from './design_system/keyboard_shortcut_hint.js'
import { ThemedText } from './design_system/themed_text.js'
import { TextInput } from './text_input.js'

export type ExportDialogProps = {
  messages: readonly Message[]
  defaultFilename?: string
  initialStep?: 'method' | 'file'
  onDone: (summary: string) => void
  onCancel: () => void
}

export function ExportDialog({
  messages,
  defaultFilename = 'copilot-transcript.md',
  initialStep = 'method',
  onDone,
  onCancel,
}: ExportDialogProps): React.ReactNode {
  const { columns } = useTerminalSize()
  const [step, setStep] = useState<'method' | 'file'>(initialStep)
  const [filename, setFilename] = useState(defaultFilename)
  const [error, setError] = useState<string | null>(null)

  const handleCopyToClipboard = () => {
    try {
      const md = renderTranscriptMarkdown(messages)
      writeTextToSystemClipboard(md)
      onDone(
        `Copied conversation (${messages.length} messages) to clipboard`,
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const handleExport = (target: string) => {
    const clean = target.trim() || defaultFilename
    const outPath = resolve(getCwd(), clean)
    try {
      const md = renderTranscriptMarkdown(messages)
      const lower = outPath.toLowerCase()
      if (lower.endsWith('.svg')) {
        const svg = renderAnsiToSvg(md, { title: 'Copilot CLI Transcript' })
        writeFileSync(outPath, svg, 'utf8')
      } else if (lower.endsWith('.png')) {
        const png = renderAnsiToPng(md)
        writeFileSync(outPath, png)
      } else {
        writeFileSync(outPath, md, 'utf8')
      }
      onDone(`Exported conversation (${messages.length} messages) to ${outPath}`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <Dialog
      title="Export Conversation (/export)"
      subtitle={
        step === 'method'
          ? 'Select how you would like to export this conversation'
          : 'Enter .md, .svg, or .png file path to export transcript'
      }
      width={Math.min(72, columns)}
      overlayId="export-dialog"
      onCancel={() => {
        if (step === 'file') {
          setError(null)
          setStep('method')
        } else {
          onCancel()
        }
      }}
      footer={
        step === 'file' ? (
          <Byline>
            <KeyboardShortcutHint shortcut="Enter" action="save" />
            <KeyboardShortcutHint shortcut="Esc" action="go back" />
          </Byline>
        ) : undefined
      }
    >
      <Box flexDirection="column" gap={1}>
        {step === 'method' ? (
          <Select<'clipboard' | 'file'>
            options={[
              {
                label: 'Copy to clipboard',
                description: 'Copy the conversation to your system clipboard',
                value: 'clipboard',
              },
              {
                label: 'Save to file',
                description:
                  'Save the conversation to a .md, .svg, or .png file',
                value: 'file',
              },
            ]}
            onChange={choice => {
              if (choice === 'clipboard') {
                handleCopyToClipboard()
              } else {
                setError(null)
                setStep('file')
              }
            }}
            onCancel={onCancel}
          />
        ) : (
          <Box flexDirection="row" gap={1}>
            <ThemedText bold>File:</ThemedText>
            <TextInput
              value={filename}
              onChange={setFilename}
              onSubmit={handleExport}
            />
          </Box>
        )}
        {error ? <ThemedText color="error">{error}</ThemedText> : null}
      </Box>
    </Dialog>
  )
}
