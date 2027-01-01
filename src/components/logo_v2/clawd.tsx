import React from 'react'
import { Box } from '../../ink/components/box.js'
import { Text } from '../../ink/components/text.js'
import { ThemedText } from '../design_system/themed_text.js'

export type ClawdPose =
  | 'default'
  | 'arms-up'
  | 'look-left'
  | 'look-right'

export type ClawdProps = {
  pose?: ClawdPose
  terminal?: string
}

type Segments = {
  r1L: string
  r1E: string
  r1R: string
  r2L: string
  r2R: string
}

const POSES: Record<ClawdPose, Segments> = {
  default: { r1L: ' ▐', r1E: '▛███▜', r1R: '▌', r2L: '▝▜', r2R: '▛▘' },
  'look-left': { r1L: ' ▐', r1E: '▟███▟', r1R: '▌', r2L: '▝▜', r2R: '▛▘' },
  'look-right': { r1L: ' ▐', r1E: '▙███▙', r1R: '▌', r2L: '▝▜', r2R: '▛▘' },
  'arms-up': { r1L: '▗▟', r1E: '▛███▜', r1R: '▙▖', r2L: ' ▜', r2R: '▛ ' },
}

const APPLE_EYES: Record<ClawdPose, string> = {
  default: ' ▗   ▖ ',
  'look-left': ' ▘   ▘ ',
  'look-right': ' ▝   ▝ ',
  'arms-up': ' ▗   ▖ ',
}

export function Clawd({
  pose = 'default',
  terminal = process.env.TERM_PROGRAM,
}: ClawdProps = {}): React.ReactNode {
  if (terminal === 'Apple_Terminal') {
    return <AppleTerminalClawd pose={pose} />
  }
  const p = POSES[pose]
  return (
    <Box flexDirection="column">
      <Text>
        <ThemedText color="clawd_body">{p.r1L}</ThemedText>
        <ThemedText color="clawd_body" backgroundColor="clawd_background">
          {p.r1E}
        </ThemedText>
        <ThemedText color="clawd_body">{p.r1R}</ThemedText>
      </Text>
      <Text>
        <ThemedText color="clawd_body">{p.r2L}</ThemedText>
        <ThemedText color="clawd_body" backgroundColor="clawd_background">
          █████
        </ThemedText>
        <ThemedText color="clawd_body">{p.r2R}</ThemedText>
      </Text>
      <ThemedText color="clawd_body">
        {'  '}▘▘ ▝▝{'  '}
      </ThemedText>
    </Box>
  )
}

function AppleTerminalClawd({ pose }: { pose: ClawdPose }): React.ReactNode {
  return (
    <Box flexDirection="column" alignItems="center">
      <Text>
        <ThemedText color="clawd_body">▗</ThemedText>
        <ThemedText color="clawd_background" backgroundColor="clawd_body">
          {APPLE_EYES[pose]}
        </ThemedText>
        <ThemedText color="clawd_body">▖</ThemedText>
      </Text>
      <ThemedText backgroundColor="clawd_body">{' '.repeat(7)}</ThemedText>
      <ThemedText color="clawd_body">▘▘ ▝▝</ThemedText>
    </Box>
  )
}
