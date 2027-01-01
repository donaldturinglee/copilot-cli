import React, { useCallback, useState } from 'react'
import { useTerminalSize } from '../../../hooks/use_terminal_size.js'
import { Box } from '../../../ink/components/box.js'
import { useInput } from '../../../ink/hooks/use_input.js'
import type {
  PermissionBehavior,
  PermissionUpdate,
} from '../../../types/permissions.js'
import {
  type PermissionRuleValidationResult,
  validatePermissionRule,
} from '../../../utilities/settings/permission_validation.js'
import { ThemedText } from '../../design_system/themed_text.js'
import { TextInput } from '../../text_input.js'
import { parseRuleExpression } from './permission_rule_list.js'

export type EditableRuleDestination =
  | 'session'
  | 'localSettings'
  | 'projectSettings'
  | 'userSettings'

const BEHAVIORS: readonly PermissionBehavior[] = ['allow', 'deny', 'ask']

const DESTINATIONS: ReadonlyArray<{
  value: EditableRuleDestination
  label: string
}> = [
  { value: 'session', label: 'Session (in-memory)' },
  { value: 'localSettings', label: 'Local (.copilot/settings.local.json)' },
  { value: 'projectSettings', label: 'Project (.copilot/settings.json)' },
  { value: 'userSettings', label: 'User (~/.copilot/settings.json)' },
]

export function validateRuleExpression(
  expr: string,
): PermissionRuleValidationResult {
  const trimmed = expr.trim()
  if (!trimmed) {
    return {
      valid: false,
      error: 'Rule expression cannot be empty.',
      examples: ['Bash(npm test:*)', 'FileEdit(src/**)', 'Read'],
    }
  }
  return validatePermissionRule(trimmed)
}

export type AddPermissionRuleFormProps = {
  defaultBehavior?: PermissionBehavior
  defaultDestination?: EditableRuleDestination
  initialExpression?: string
  isActive?: boolean
  onSubmit: (update: PermissionUpdate) => void
  onCancel?: () => void
}

type ActiveFormField = 'expression' | 'behavior' | 'destination'
const FORM_FIELDS: readonly ActiveFormField[] = [
  'expression',
  'behavior',
  'destination',
]

export function AddPermissionRuleForm({
  defaultBehavior = 'allow',
  defaultDestination = 'localSettings',
  initialExpression = '',
  isActive = true,
  onSubmit,
  onCancel,
}: AddPermissionRuleFormProps): React.ReactNode {
  const [expression, setExpression] = useState(initialExpression)
  const [behavior, setBehavior] = useState<PermissionBehavior>(defaultBehavior)
  const [destination, setDestination] =
    useState<EditableRuleDestination>(defaultDestination)
  const [activeField, setActiveField] = useState<ActiveFormField>('expression')
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  const handleExpressionChange = useCallback((next: string) => {
    setExpression(next)
    setErrorMessage(null)
  }, [])

  const trySubmit = useCallback(
    (rawExpr?: string) => {
      const candidate = (rawExpr ?? expression).trim()
      const check = validateRuleExpression(candidate)
      if (!check.valid) {
        setErrorMessage(
          check.suggestion
            ? `${check.error ?? 'Invalid rule'} — ${check.suggestion}`
            : (check.error ?? 'Invalid permission rule expression.'),
        )
        return
      }
      const parsed = parseRuleExpression(candidate)
      setErrorMessage(null)
      onSubmit({
        type: 'addRules',
        behavior,
        destination,
        rules: [parsed],
      })
    },
    [behavior, destination, expression, onSubmit],
  )

  useInput(
    (input, key, event) => {
      if (key.escape) {
        if (onCancel) {
          onCancel()
          event.stopImmediatePropagation()
        }
        return
      }

      if (key.tab) {
        setActiveField(curr => {
          const idx = FORM_FIELDS.indexOf(curr)
          const delta = key.shift ? -1 : 1
          return (
            FORM_FIELDS[
              (idx + delta + FORM_FIELDS.length) % FORM_FIELDS.length
            ] ?? 'expression'
          )
        })
        event.stopImmediatePropagation()
        return
      }

      if (key.upArrow) {
        setActiveField(curr => {
          const idx = FORM_FIELDS.indexOf(curr)
          return FORM_FIELDS[Math.max(0, idx - 1)] ?? 'expression'
        })
        event.stopImmediatePropagation()
        return
      }

      if (key.downArrow) {
        setActiveField(curr => {
          const idx = FORM_FIELDS.indexOf(curr)
          return (
            FORM_FIELDS[Math.min(FORM_FIELDS.length - 1, idx + 1)] ??
            'destination'
          )
        })
        event.stopImmediatePropagation()
        return
      }

      if (activeField === 'behavior') {
        if (key.leftArrow || key.rightArrow || input === ' ') {
          const delta = key.leftArrow ? -1 : 1
          setBehavior(curr => {
            const idx = BEHAVIORS.indexOf(curr)
            return (
              BEHAVIORS[(idx + delta + BEHAVIORS.length) % BEHAVIORS.length] ??
              'allow'
            )
          })
          event.stopImmediatePropagation()
          return
        }
        if (key.return) {
          trySubmit()
          event.stopImmediatePropagation()
          return
        }
      }

      if (activeField === 'destination') {
        if (key.leftArrow || key.rightArrow || input === ' ') {
          const delta = key.leftArrow ? -1 : 1
          setDestination(curr => {
            const idx = DESTINATIONS.findIndex(d => d.value === curr)
            const next =
              DESTINATIONS[
                (idx + delta + DESTINATIONS.length) % DESTINATIONS.length
              ]
            return next?.value ?? 'localSettings'
          })
          event.stopImmediatePropagation()
          return
        }
        if (key.return) {
          trySubmit()
          event.stopImmediatePropagation()
        }
      }
    },
    { isActive },
  )

  const { columns } = useTerminalSize()
  const inputViewportWidth = Math.max(24, Math.min(54, columns - 18))

  return (
    <Box flexDirection="column" gap={1}>
      <ThemedText bold color="suggestion">
        Add Permission Rule
      </ThemedText>

      <Box flexDirection="column">
        <Box flexDirection="row" gap={1}>
          <ThemedText
            bold={activeField === 'expression'}
            color={activeField === 'expression' ? 'suggestion' : 'inactive'}
          >
            {activeField === 'expression' ? '❯' : ' '} Rule:
          </ThemedText>
          <TextInput
            value={expression}
            onChange={handleExpressionChange}
            onSubmit={val => trySubmit(val)}
            placeholder="e.g. Bash(npm test:*) or FileEdit(src/**)"
            isActive={isActive && activeField === 'expression'}
            viewportWidth={inputViewportWidth}
          />
        </Box>

        <Box flexDirection="row" flexWrap="wrap" gap={1}>
          <ThemedText
            bold={activeField === 'behavior'}
            color={activeField === 'behavior' ? 'suggestion' : 'inactive'}
          >
            {activeField === 'behavior' ? '❯' : ' '} Behavior:
          </ThemedText>
          {BEHAVIORS.map(b => {
            const selected = b === behavior
            const color =
              b === 'allow' ? 'success' : b === 'deny' ? 'error' : 'warning'
            return (
              <ThemedText
                key={b}
                bold={selected}
                underline={selected}
                color={selected ? color : 'inactive'}
              >
                [{b}]
              </ThemedText>
            )
          })}
        </Box>

        <Box flexDirection="row" flexWrap="wrap" gap={1}>
          <ThemedText
            bold={activeField === 'destination'}
            color={activeField === 'destination' ? 'suggestion' : 'inactive'}
          >
            {activeField === 'destination' ? '❯' : ' '} Scope:
          </ThemedText>
          {DESTINATIONS.map(d => {
            const selected = d.value === destination
            return (
              <ThemedText
                key={d.value}
                bold={selected}
                underline={selected}
                color={selected ? 'suggestion' : 'inactive'}
              >
                [{d.value}]
              </ThemedText>
            )
          })}
        </Box>
      </Box>

      {errorMessage ? (
        <ThemedText color="error">{errorMessage}</ThemedText>
      ) : null}

      <ThemedText dimColor>
        Tab/Up/Down switch fields · Left/Right cycle options · Enter save · Esc cancel
      </ThemedText>
    </Box>
  )
}
