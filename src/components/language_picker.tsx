import React, { useCallback, useMemo } from 'react'
import { Box } from '../ink/components/box.js'
import { useOptionalAppStateStore } from '../state/app_state.js'
import { updateSettingsForSource } from '../utilities/settings/settings.js'
import { Select } from './custom_select/select.js'
import { Dialog } from './design_system/dialog.js'
import { ThemedText } from './design_system/themed_text.js'

export type SupportedLanguage = {
  readonly code: string
  readonly label: string
  readonly nativeName: string
}

export const SUPPORTED_LANGUAGES: readonly SupportedLanguage[] = [
  { code: 'en', label: 'English', nativeName: 'English' },
  { code: 'es', label: 'Spanish', nativeName: 'Español' },
  { code: 'fr', label: 'French', nativeName: 'Français' },
  { code: 'de', label: 'German', nativeName: 'Deutsch' },
  { code: 'ja', label: 'Japanese', nativeName: '日本語' },
  { code: 'zh-CN', label: 'Chinese (Simplified)', nativeName: '简体中文' },
  { code: 'zh-TW', label: 'Chinese (Traditional)', nativeName: '繁體中文' },
  { code: 'ko', label: 'Korean', nativeName: '한국어' },
  { code: 'pt-BR', label: 'Portuguese (Brazil)', nativeName: 'Português (Brasil)' },
  { code: 'it', label: 'Italian', nativeName: 'Italiano' },
  { code: 'ru', label: 'Russian', nativeName: 'Русский' },
  { code: 'ar', label: 'Arabic', nativeName: 'العربية' },
  { code: 'hi', label: 'Hindi', nativeName: 'हिन्दी' },
] as const

export function persistPreferredLanguage(langCode: string): {
  error: Error | null
} {
  return updateSettingsForSource('userSettings', { language: langCode })
}

function resolveDefaultLanguageCode(currentLanguage?: string): string {
  if (!currentLanguage) return 'en'
  const normalized = currentLanguage.trim().toLowerCase()
  const exact = SUPPORTED_LANGUAGES.find(
    l =>
      l.code.toLowerCase() === normalized ||
      l.label.toLowerCase() === normalized ||
      l.nativeName.toLowerCase() === normalized,
  )
  return exact?.code ?? 'en'
}

export type LanguagePickerProps = {
  currentLanguage?: string
  persistToSettings?: boolean
  onSelect: (langCode: string) => void
  onCancel: () => void
}

export function LanguagePicker({
  currentLanguage,
  persistToSettings = true,
  onSelect,
  onCancel,
}: LanguagePickerProps): React.ReactNode {
  const store = useOptionalAppStateStore()
  const defaultCode = useMemo(
    () => resolveDefaultLanguageCode(currentLanguage),
    [currentLanguage],
  )

  const options = useMemo(
    () =>
      SUPPORTED_LANGUAGES.map(lang => ({
        label: `${lang.label} (${lang.nativeName})`,
        value: lang.code,
        description: `Code: ${lang.code}`,
      })),
    [],
  )

  const handleSelect = useCallback(
    (langCode: string) => {
      if (persistToSettings) {
        persistPreferredLanguage(langCode)
      }
      if (store) {
        store.setState(prev => ({
          ...prev,
          settings: {
            ...prev.settings,
            language: langCode,
          },
        }))
      }
      onSelect(langCode)
    },
    [onSelect, persistToSettings, store],
  )

  return (
    <Dialog
      title="Select Preferred Language (/language)"
      subtitle={`Current: ${currentLanguage ?? 'en (default)'}`}
      width={70}
      overlayId="language-picker"
      onCancel={onCancel}
    >
      <Box flexDirection="column" gap={1}>
        <Select
          options={options}
          defaultValue={defaultCode}
          visibleOptionCount={9}
          onChange={handleSelect}
          onCancel={onCancel}
        />
        <ThemedText dimColor>
          Saves preferred response &amp; UI language to user settings.
        </ThemedText>
      </Box>
    </Dialog>
  )
}
