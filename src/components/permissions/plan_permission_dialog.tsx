import React, { useCallback, useMemo, useState } from 'react'
import { Box } from '../../ink/components/box.js'
import { useInput } from '../../ink/hooks/use_input.js'
import { getPlan } from '../../utilities/plans.js'
import { Select } from '../custom_select/select.js'
import { ThemedBox } from '../design_system/themed_box.js'
import { ThemedText } from '../design_system/themed_text.js'
import { Markdown } from '../markdown.js'
import { PermissionDialog } from './permission_dialog.js'
import type { PermissionDialogProps } from './types.js'

const PLAN_PAGE_LINES = 14

export function PlanPermissionDialog({
  request,
  width = 76,
  onResolve,
}: PermissionDialogProps): React.ReactNode {
  const [feedback, setFeedback] = useState('')
  const [scrollOffset, setScrollOffset] = useState(0)
  const [showAll, setShowAll] = useState(false)
  const [isFeedbackFocused, setIsFeedbackFocused] = useState(false)

  const plan = useMemo(() => {
    if (typeof request.input.plan === 'string' && request.input.plan.trim()) {
      return request.input.plan
    }
    const stored = getPlan(request.context?.agentId)
    if (stored && stored.trim()) {
      return stored
    }
    return 'Ready to exit plan mode and start implementing.'
  }, [request.context?.agentId, request.input.plan])

  const planLines = useMemo(() => plan.split('\n'), [plan])
  const canScroll = planLines.length > PLAN_PAGE_LINES
  const maxOffset = Math.max(0, planLines.length - PLAN_PAGE_LINES)
  const clampedOffset = Math.min(scrollOffset, maxOffset)

  const visiblePlan = showAll || !canScroll
    ? plan
    : planLines
        .slice(clampedOffset, clampedOffset + PLAN_PAGE_LINES)
        .join('\n')

  useInput(
    (input, key, event) => {
      if (key.ctrl && input === 'e') {
        setShowAll(prev => !prev)
        event.stopImmediatePropagation()
        return
      }
      if (!canScroll || showAll) return
      if (key.pageUp || key.leftArrow) {
        setScrollOffset(prev => Math.max(0, prev - PLAN_PAGE_LINES))
        event.stopImmediatePropagation()
      } else if (key.pageDown || key.rightArrow) {
        setScrollOffset(prev => Math.min(maxOffset, prev + PLAN_PAGE_LINES))
        event.stopImmediatePropagation()
      }
    },
    { isActive: canScroll && !isFeedbackFocused },
  )

  const approveAcceptEdits = useCallback(() => {
    const clean = feedback.trim()
    onResolve({
      behavior: 'allow',
      ...(clean
        ? {
            updatedInput: {
              ...request.input,
              userFeedback: clean,
            },
          }
        : {}),
      updatedPermissions: [
        { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
      ],
    })
  }, [feedback, onResolve, request.input])

  return (
    <PermissionDialog
      title="Ready to code?"
      subtitle="Here is Copilot's plan:"
      color="planMode"
      width={width}
      overlayId={`perm-${request.id}`}
      onCycleMode={approveAcceptEdits}
      onCancel={() =>
        onResolve({ behavior: 'deny', message: 'User chose to keep planning.' })
      }
    >
      <Box flexDirection="column" gap={1}>
        <ThemedBox
          borderStyle="dashed"
          borderColor="subtle"
          borderLeft={false}
          borderRight={false}
          paddingX={1}
          flexDirection="column"
        >
          <Markdown>{visiblePlan}</Markdown>
          {canScroll ? (
            <ThemedText dimColor>
              {showAll
                ? `Showing all ${planLines.length} lines (Ctrl+E to collapse)`
                : `Lines ${clampedOffset + 1}–${Math.min(planLines.length, clampedOffset + PLAN_PAGE_LINES)} of ${planLines.length} (←/→ or PgUp/PgDn to scroll · Ctrl+E to expand)`}
            </ThemedText>
          ) : null}
        </ThemedBox>
        <ThemedText>Would you like to proceed?</ThemedText>
        <Select
          onFocus={val => setIsFeedbackFocused(val === 'deny_feedback')}
          options={[
            {
              label: 'Yes, approve plan and accept edits automatically (shift+tab)',
              value: 'accept_edits',
            },
            {
              label: 'Yes, approve plan (manual edit approvals)',
              value: 'default_mode',
            },
            { label: 'No, stay in plan mode and revise', value: 'deny' },
            {
              type: 'input',
              label: 'Tell Copilot how to revise the plan…',
              placeholder: 'Tell Copilot how to revise the plan…',
              value: 'deny_feedback',
              inputValue: feedback,
              onInputChange: setFeedback,
              onInputSubmit: text => {
                const clean = text.trim()
                onResolve({
                  behavior: 'deny',
                  message: clean
                    ? `User requested plan revisions: ${clean}`
                    : 'User rejected plan; keep revising.',
                })
              },
            },
          ]}
          onChange={choice => {
            if (choice === 'accept_edits') {
              approveAcceptEdits()
            } else if (choice === 'default_mode') {
              onResolve({
                behavior: 'allow',
                updatedPermissions: [
                  { type: 'setMode', mode: 'default', destination: 'session' },
                ],
              })
            } else {
              onResolve({
                behavior: 'deny',
                message: 'User rejected plan; keep revising.',
              })
            }
          }}
        />
      </Box>
    </PermissionDialog>
  )
}

export function EnterPlanModePermissionDialog({
  request,
  width = 76,
  onResolve,
}: PermissionDialogProps): React.ReactNode {
  const [feedback, setFeedback] = useState('')

  return (
    <PermissionDialog
      title="Enter plan mode?"
      subtitle="Copilot wants to explore the codebase in read-only plan mode before making edits."
      color="planMode"
      width={width}
      overlayId={`perm-${request.id}`}
      onCancel={() =>
        onResolve({
          behavior: 'deny',
          message: 'User declined entering plan mode.',
        })
      }
    >
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="column">
          <ThemedText>In plan mode, Copilot will:</ThemedText>
          <ThemedText dimColor>  · Explore the codebase thoroughly</ThemedText>
          <ThemedText dimColor>  · Identify existing patterns</ThemedText>
          <ThemedText dimColor>  · Design an implementation strategy</ThemedText>
          <ThemedText dimColor>  · Present a plan for your approval</ThemedText>
          <ThemedText dimColor>
            No code changes will be made until you approve the plan.
          </ThemedText>
        </Box>
        <Select
          options={[
            { label: 'Yes, enter plan mode', value: 'allow' },
            {
              label: 'No, start implementing now',
              value: 'deny',
            },
            {
              type: 'input',
              label: 'Tell Copilot what to do instead…',
              placeholder: 'Tell Copilot what to do instead…',
              value: 'deny_feedback',
              inputValue: feedback,
              onInputChange: setFeedback,
              onInputSubmit: text => {
                const clean = text.trim()
                onResolve({
                  behavior: 'deny',
                  message: clean
                    ? `User declined plan mode: ${clean}`
                    : 'User declined entering plan mode; proceed directly with implementation.',
                })
              },
            },
          ]}
          onChange={choice => {
            if (choice === 'allow') {
              onResolve({ behavior: 'allow' })
            } else {
              onResolve({
                behavior: 'deny',
                message:
                  'User declined entering plan mode; proceed directly with implementation.',
              })
            }
          }}
        />
      </Box>
    </PermissionDialog>
  )
}
