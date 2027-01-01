import { existsSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { FIGURES } from '../../constants/figures.js'
import type { LogOption } from '../../types/logs.js'
import { getCwd } from '../../utilities/cwd.js'
import type { FeedConfig, FeedLine } from './feed.js'

export type OnboardingTipStep = {
  id: string
  text: string
  isComplete: boolean
  isEnabled: boolean
}

function formatRelativeTime(modified: Date | number | string | undefined): string {
  if (!modified) return ''
  const ts =
    modified instanceof Date
      ? modified.getTime()
      : typeof modified === 'number'
        ? modified
        : Date.parse(modified)
  if (!Number.isFinite(ts)) return ''
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000))
  if (diffSec < 60) return 'just now'
  const min = Math.floor(diffSec / 60)
  if (min < 60) return `${min}m ago`
  const hr = Math.floor(min / 60)
  if (hr < 24) return `${hr}h ago`
  const days = Math.floor(hr / 24)
  return `${days}d ago`
}

export function getDefaultOnboardingSteps(cwd: string = getCwd()): OnboardingTipStep[] {
  const hasInstructions =
    existsSync(join(cwd, 'INSTRUCTIONS.md')) ||
    existsSync(join(cwd, '.copilot', 'INSTRUCTIONS.md'))
  return [
    {
      id: 'ask',
      text: 'Ask Copilot questions about your codebase or edit files',
      isComplete: false,
      isEnabled: true,
    },
    {
      id: 'init',
      text: 'Run /init to create an INSTRUCTIONS.md file with project rules',
      isComplete: hasInstructions,
      isEnabled: true,
    },
    {
      id: 'provider',
      text: 'Run /provider or /model to switch LLM providers and models',
      isComplete: false,
      isEnabled: true,
    },
  ]
}

export function createRecentActivityFeed(
  activities: readonly LogOption[],
): FeedConfig {
  const lines: FeedLine[] = activities.slice(0, 3).map(log => {
    const time = formatRelativeTime(
      (log as { modified?: Date | number | string }).modified,
    )
    const description =
      log.summary && log.summary !== 'No prompt'
        ? log.summary
        : log.firstPrompt
    return {
      text: description || '',
      timestamp: time || undefined,
    }
  })

  return {
    title: 'Recent activity',
    lines,
    footer: lines.length > 0 ? '/resume for more' : undefined,
    emptyMessage: 'No recent activity',
  }
}

export function createWhatsNewFeed(releaseNotes: readonly string[]): FeedConfig {
  const lines: FeedLine[] = releaseNotes.map(note => ({ text: note }))
  return {
    title: "What's new",
    lines,
    footer: lines.length > 0 ? '/release-notes for more' : undefined,
    emptyMessage: 'Run /help to explore commands and shortcuts',
  }
}

export function createProjectOnboardingFeed(
  steps: readonly OnboardingTipStep[],
  cwd: string = getCwd(),
): FeedConfig {
  const enabledSteps = [...steps]
    .filter(s => s.isEnabled)
    .sort((a, b) => Number(a.isComplete) - Number(b.isComplete))

  const lines: FeedLine[] = enabledSteps.map(({ text, isComplete }) => ({
    text: `${isComplete ? `${FIGURES.tick} ` : ''}${text}`,
  }))

  if (cwd === homedir()) {
    lines.push({
      text: 'Note: You have launched Copilot CLI in your home directory. For the best experience, launch it in a project directory instead.',
    })
  }

  return {
    title: 'Tips for getting started',
    lines,
  }
}
