import React from 'react'
import { useVimInput } from '../hooks/use_vim_input.js'
import type { VimMode } from '../vim/types.js'
import { BaseTextInput } from './base_text_input.js'

export type VimTextInputProps = {
  value: string
  placeholder?: string
  initialMode?: VimMode
  isActive?: boolean
  displayOffset?: number
  viewportWidth?: number
  onChange: (value: string, cursor: number, mode: VimMode) => void
  onSubmit?: (value: string) => void
  onModeChange?: (mode: VimMode) => void
}

export function VimTextInput({
  value,
  placeholder = '',
  initialMode = 'INSERT',
  isActive = true,
  displayOffset = 0,
  viewportWidth = 80,
  onChange,
  onSubmit,
  onModeChange,
}: VimTextInputProps): React.ReactNode {
  const { engine } = useVimInput({
    initialValue: value,
    initialMode,
    isActive,
    onChange,
    onSubmit,
    onModeChange,
  })

  if (engine.doc.text !== value) {
    engine.setDocument(value, Math.min(engine.doc.cursor, value.length))
  }

  const text =
    displayOffset > 0 ? engine.doc.text.slice(displayOffset) : engine.doc.text
  const cursor =
    displayOffset > 0
      ? Math.max(0, engine.doc.cursor - displayOffset)
      : engine.doc.cursor

  return (
    <BaseTextInput
      value={text}
      cursor={cursor}
      placeholder={placeholder}
      showCursor={isActive}
      multiline={true}
      viewportWidth={viewportWidth}
    />
  )
}
