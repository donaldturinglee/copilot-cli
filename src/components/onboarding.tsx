import React, { useState } from 'react'
import { useTerminalSize } from '../hooks/use_terminal_size.js'
import { Box } from '../ink/components/box.js'
import { useInput } from '../ink/hooks/use_input.js'
import { saveGlobalConfig } from '../utilities/config.js'
import type { ThemeName } from '../utilities/theme.js'
import { KeyboardShortcutHint } from './design_system/keyboard_shortcut_hint.js'
import { ThemedText } from './design_system/themed_text.js'
import { useTheme } from './design_system/theme_provider.js'
import { WelcomeV2 } from './logo_v2/welcome_v2.js'
import { ThemePicker } from './theme_picker.js'
import { OrderedList } from './ui/ordered_list.js'
import { OrderedListItem } from './ui/ordered_list_item.js'

export type OnboardingProps = {
  onComplete?: (selectedTheme: ThemeName) => void
  onDone?: () => void
  onCancel?: () => void
  persist?: boolean
}

type OnboardingStepId = 'theme' | 'security'

/**
 * 1:1 `v1` Onboarding flow:
 * 1. `<WelcomeV2 />` 58-col starry pixel landscape banner
 * 2. `<ThemePicker />` with live dashed `<StructuredDiff />` syntax preview
 * 3. Security notes confirmation (`Press Enter to continue`)
 */
export function Onboarding({
  onComplete,
  onDone,
  onCancel,
  persist = true,
}: OnboardingProps): React.ReactNode {
  const [currentTheme, setTheme] = useTheme()
  const [step, setStep] = useState<OnboardingStepId>('theme')
  const [chosenTheme, setChosenTheme] = useState<ThemeName>(currentTheme)
  const { columns } = useTerminalSize()
  const notesWidth = Math.min(70, Math.max(32, columns - 4))

  const finishOnboarding = (finalTheme: ThemeName) => {
    setTheme(finalTheme)
    if (persist) {
      saveGlobalConfig(prev => ({
        ...prev,
        theme: finalTheme,
        hasCompletedOnboarding: true,
      }))
    }
    onComplete?.(finalTheme)
    onDone?.()
  }

  useInput(
    (_ch, key, event) => {
      if (step !== 'security') return
      if (key.return) {
        finishOnboarding(chosenTheme)
        event.stopImmediatePropagation()
      } else if (key.escape) {
        setStep('theme')
        event.stopImmediatePropagation()
      }
    },
    { isActive: step === 'security' },
  )

  return (
    <Box flexDirection="column">
      <WelcomeV2 />
      <Box flexDirection="column" marginTop={1}>
        {step === 'theme' ? (
          <Box marginX={1}>
            <ThemePicker
              onThemeSelect={newTheme => {
                setChosenTheme(newTheme)
                setTheme(newTheme)
                setStep('security')
              }}
              onCancel={onCancel}
              showIntroText={true}
              helpText="To change this later, run /theme"
              hideEscToCancel={true}
              persistSyntaxToggle={persist}
            />
          </Box>
        ) : (
          <Box flexDirection="column" gap={1} paddingLeft={1}>
            <ThemedText bold>Security notes:</ThemedText>
            <Box flexDirection="column" width={notesWidth}>
              <OrderedList>
                <OrderedListItem>
                  <Box flexDirection="column">
                    <ThemedText>Copilot can make mistakes</ThemedText>
                    <ThemedText dimColor>
                      You should always review Copilot&apos;s responses,
                      especially when running code.
                    </ThemedText>
                  </Box>
                </OrderedListItem>
                <OrderedListItem>
                  <Box flexDirection="column">
                    <ThemedText>
                      Due to prompt injection risks, only use it with code you
                      trust
                    </ThemedText>
                    <ThemedText dimColor>
                      Review untrusted repositories carefully before approving
                      shell or file tools.
                    </ThemedText>
                  </Box>
                </OrderedListItem>
              </OrderedList>
            </Box>
            <ThemedText color="permission">
              <KeyboardShortcutHint shortcut="Enter" action="to continue" />
            </ThemedText>
          </Box>
        )}
      </Box>
    </Box>
  )
}
