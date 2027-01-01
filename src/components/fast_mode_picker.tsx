import React, { useState } from 'react'
import { LIGHTNING_BOLT } from '../constants/figures.js'
import { Box } from '../ink/components/box.js'
import { useInput } from '../ink/hooks/use_input.js'
import { Dialog } from './design_system/dialog.js'
import { ThemedText } from './design_system/themed_text.js'
import { FastIcon } from './fast_icon.js'

export type FastModePickerProps = {
  initialEnabled: boolean
  activeModel: string
  onConfirm: (enabled: boolean) => void
  onCancel: () => void
}

/**
 * `v1`-parity `/fast` interactive `<Dialog color="fastMode">` toggle picker.
 * Supports `Tab` / `Space` / `←` / `→` to toggle, `Enter` to confirm, and `Esc` to cancel.
 */
export function FastModePicker({
  initialEnabled,
  activeModel,
  onConfirm,
  onCancel,
}: FastModePickerProps): React.ReactNode {
  const [enabled, setEnabled] = useState(initialEnabled)

  useInput((input, key, event) => {
    if (key.tab || input === ' ' || key.leftArrow || key.rightArrow) {
      setEnabled(prev => !prev)
      event.stopImmediatePropagation()
      return
    }
    if (key.return) {
      onConfirm(enabled)
      event.stopImmediatePropagation()
    }
  })

  return (
    <Dialog
      title={`${LIGHTNING_BOLT} Fast mode (/fast)`}
      subtitle={`Low-latency streaming priority for ${activeModel}`}
      color="fastMode"
      overlayId="fast-mode-picker"
      onCancel={onCancel}
    >
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="row" gap={2} marginLeft={2}>
          <FastIcon active={true} />
          <ThemedText bold>Fast mode</ThemedText>
          <ThemedText
            color={enabled ? 'fastMode' : 'inactive'}
            bold={enabled}
          >
            {enabled ? 'ON' : 'OFF'}
          </ThemedText>
        </Box>
        <ThemedText dimColor>Tab or Space to toggle</ThemedText>
      </Box>
    </Dialog>
  )
}
