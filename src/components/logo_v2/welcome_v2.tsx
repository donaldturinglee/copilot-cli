import React from 'react'
import { Box } from '../../ink/components/box.js'
import { Text } from '../../ink/components/text.js'
import { ThemedText } from '../design_system/themed_text.js'
import { useTheme } from '../design_system/theme_provider.js'

const WELCOME_V2_WIDTH = 58

export type WelcomeV2Props = {
  version?: string
  terminal?: string
}

export function WelcomeV2({
  version,
  terminal = process.env.TERM_PROGRAM,
}: WelcomeV2Props = {}): React.ReactNode {
  const [theme] = useTheme()
  const resolvedVersion =
    version ??
    (globalThis as unknown as { MACRO?: { VERSION?: string } }).MACRO
      ?.VERSION ??
    '0.1.0'
  const welcomeMessage = 'Welcome to Copilot CLI'

  if (terminal === 'Apple_Terminal') {
    return (
      <AppleTerminalWelcomeV2
        theme={theme}
        welcomeMessage={welcomeMessage}
        version={resolvedVersion}
      />
    )
  }

  if (['light', 'light-daltonized', 'light-ansi'].includes(theme)) {
    return (
      <Box flexDirection="column" width={WELCOME_V2_WIDTH}>
        <Text>
          <ThemedText color="claude">{welcomeMessage} </ThemedText>
          <ThemedText dimColor>v{resolvedVersion}</ThemedText>
        </Text>
        <ThemedText>{'…'.repeat(WELCOME_V2_WIDTH)}</ThemedText>
        <Text>{'                                                          '}</Text>
        <Text>{'                                                          '}</Text>
        <Text>{'            ░░░░░░                                        '}</Text>
        <Text>{'    ░░░   ░░░░░░░░░░                                      '}</Text>
        <Text>{'   ░░░░░░░░░░░░░░░░░░░                                    '}</Text>
        <Text>{'                                                          '}</Text>
        <Text>
          <ThemedText dimColor>{'                           ░░░░'}</ThemedText>
          <Text>{'                     ██    '}</Text>
        </Text>
        <Text>
          <ThemedText dimColor>
            {'                         ░░░░░░░░░░'}
          </ThemedText>
          <Text>{'               ██▒▒██  '}</Text>
        </Text>
        <Text>{'                                            ▒▒      ██   ▒'}</Text>
        <Text>
          {'      '}
          <ThemedText color="clawd_body"> █████████ </ThemedText>
          {'                         ▒▒░░▒▒      ▒ ▒▒'}
        </Text>
        <Text>
          {'      '}
          <ThemedText color="clawd_body" backgroundColor="clawd_background">
            ██▄█████▄██
          </ThemedText>
          {'                           ▒▒         ▒▒ '}
        </Text>
        <Text>
          {'      '}
          <ThemedText color="clawd_body"> █████████ </ThemedText>
          {'                          ░          ▒   '}
        </Text>
        <Text>
          {'…………………'}
          <ThemedText color="clawd_body">{'█ █   █ █'}</ThemedText>
          {'………………………………………░………………▒……………'}
        </Text>
      </Box>
    )
  }

  return (
    <Box flexDirection="column" width={WELCOME_V2_WIDTH}>
      <Text>
        <ThemedText color="claude">{welcomeMessage} </ThemedText>
        <ThemedText dimColor>v{resolvedVersion}</ThemedText>
      </Text>
      <ThemedText>{'…'.repeat(WELCOME_V2_WIDTH)}</ThemedText>
      <Text>{'                                                          '}</Text>
      <Text>{'     *                                       █████▓▓░     '}</Text>
      <Text>{'                                 *         ███▓░     ░░   '}</Text>
      <Text>{'            ░░░░░░                        ███▓░           '}</Text>
      <Text>{'    ░░░   ░░░░░░░░░░                      ███▓░           '}</Text>
      <Text>
        <Text>{'   ░░░░░░░░░░░░░░░░░░░    '}</Text>
        <Text bold>*</Text>
        <Text>{'                ██▓░░      ▓   '}</Text>
      </Text>
      <Text>{'                                             ░▓▓███▓▓░    '}</Text>
      <ThemedText dimColor>
        {' *                                 ░░░░                   '}
      </ThemedText>
      <ThemedText dimColor>
        {'                                 ░░░░░░░░                 '}
      </ThemedText>
      <ThemedText dimColor>
        {'                               ░░░░░░░░░░░░░░░░           '}
      </ThemedText>
      <Text>
        {'      '}
        <ThemedText color="clawd_body"> █████████ </ThemedText>
        {'                                       '}
        <ThemedText dimColor>*</ThemedText>
        <Text> </Text>
      </Text>
      <Text>
        {'      '}
        <ThemedText color="clawd_body">██▄█████▄██</ThemedText>
        <Text>{'                        '}</Text>
        <Text bold>*</Text>
        <Text>{'                '}</Text>
      </Text>
      <Text>
        {'      '}
        <ThemedText color="clawd_body"> █████████ </ThemedText>
        {'     *                                   '}
      </Text>
      <Text>
        {'…………………'}
        <ThemedText color="clawd_body">{'█ █   █ █'}</ThemedText>
        {'………………………………………………'}
        {'……………………'}
      </Text>
    </Box>
  )
}

function AppleTerminalWelcomeV2({
  theme,
  welcomeMessage,
  version,
}: {
  theme: string
  welcomeMessage: string
  version: string
}): React.ReactNode {
  const isLightTheme = ['light', 'light-daltonized', 'light-ansi'].includes(
    theme,
  )

  return (
    <Box flexDirection="column" width={WELCOME_V2_WIDTH}>
      <Text>
        <ThemedText color="claude">{welcomeMessage} </ThemedText>
        <ThemedText dimColor>v{version}</ThemedText>
      </Text>
      <ThemedText>{'…'.repeat(WELCOME_V2_WIDTH)}</ThemedText>
      <Text>{'            ░░░░░░                                        '}</Text>
      <Text>{'    ░░░   ░░░░░░░░░░                                      '}</Text>
      <Text>
        {'        '}
        <ThemedText color="clawd_body">▗</ThemedText>
        <ThemedText color="clawd_background" backgroundColor="clawd_body">
          {' '}
          ▗{'     '}▖{' '}
        </ThemedText>
        <ThemedText color="clawd_body">▖</ThemedText>
        <Text>{isLightTheme ? '                  ▒▒      ▒▒ ' : '                 *          '}</Text>
      </Text>
      <Text>
        {'        '}
        <ThemedText backgroundColor="clawd_body">{' '.repeat(9)}</ThemedText>
      </Text>
      <Text>
        {'…………………'}
        <ThemedText backgroundColor="clawd_body"> </ThemedText>
        <Text> </Text>
        <ThemedText backgroundColor="clawd_body"> </ThemedText>
        <Text>{'   '}</Text>
        <ThemedText backgroundColor="clawd_body"> </ThemedText>
        <Text> </Text>
        <ThemedText backgroundColor="clawd_body"> </ThemedText>
        {'………………………………………………'}
      </Text>
    </Box>
  )
}
