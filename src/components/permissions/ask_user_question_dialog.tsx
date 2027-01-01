import React, { useCallback, useState } from 'react'
import { Box } from '../../ink/components/box.js'
import { useInput } from '../../ink/hooks/use_input.js'
import { Select } from '../custom_select/select.js'
import { SelectMulti } from '../custom_select/select_multi.js'
import { KeyboardShortcutHint } from '../design_system/keyboard_shortcut_hint.js'
import { ThemedText } from '../design_system/themed_text.js'
import { TextInput } from '../text_input.js'
import { PermissionDialog } from './permission_dialog.js'
import type { PermissionDialogProps } from './types.js'

type QuestionItem = {
  question: string
  header?: string
  multiSelect?: boolean
  options?: Array<{ label: string; description?: string; preview?: string }>
}

const OTHER_OPTION_VALUE = '__other_custom_input__'

export function AskUserQuestionDialog({
  request,
  width = 76,
  onResolve,
}: PermissionDialogProps): React.ReactNode {
  const questions = Array.isArray(request.input.questions)
    ? (request.input.questions as QuestionItem[])
    : []
  const effectiveQuestions: QuestionItem[] =
    questions.length > 0
      ? questions
      : [{ question: 'Please choose an option:' }]

  const [questionIdx, setQuestionIdx] = useState(0)
  const [collectedAnswers, setCollectedAnswers] = useState<
    Record<string, string>
  >({})
  const [typingOther, setTypingOther] = useState(false)
  const [otherText, setOtherText] = useState('')
  const [pendingMultiSelections, setPendingMultiSelections] = useState<
    string[]
  >([])
  const [focusedOptionValue, setFocusedOptionValue] = useState<string | null>(
    null,
  )

  const current = effectiveQuestions[questionIdx] ?? effectiveQuestions[0]!
  const focusedPreview =
    current.options?.find(o => o.label === focusedOptionValue)?.preview ?? null
  const baseOptions = current.options?.length
    ? current.options.map(o => ({
        label: o.label,
        value: o.label,
        description: o.description,
      }))
    : [
        { label: 'Yes', value: 'Yes' },
        { label: 'No', value: 'No' },
      ]

  const selectOptions = [
    ...baseOptions,
    {
      label: 'Other…',
      value: OTHER_OPTION_VALUE,
      description: 'Type a custom answer',
    },
  ]

  const commitAnswer = (answer: string) => {
    const nextAnswers = {
      ...collectedAnswers,
      [current.question]: answer,
    }
    setTypingOther(false)
    setOtherText('')
    setPendingMultiSelections([])
    if (questionIdx + 1 < effectiveQuestions.length) {
      setCollectedAnswers(nextAnswers)
      setQuestionIdx(questionIdx + 1)
      return
    }
    onResolve({
      behavior: 'allow',
      updatedInput: {
        ...request.input,
        answers: nextAnswers,
      },
    })
  }

  const handleBackOrDismiss = useCallback(() => {
    if (typingOther) {
      setTypingOther(false)
      setOtherText('')
      setPendingMultiSelections([])
      return
    }
    if (questionIdx > 0) {
      setQuestionIdx(questionIdx - 1)
      return
    }
    onResolve({ behavior: 'deny', message: 'User dismissed question.' })
  }, [onResolve, questionIdx, typingOther])

  useInput(
    (_input, key, event) => {
      if (typingOther) {
        if (key.escape) {
          handleBackOrDismiss()
          event.stopImmediatePropagation()
        }
        return
      }
      if (effectiveQuestions.length > 1) {
        if (key.tab || key.leftArrow || key.rightArrow) {
          const delta = key.leftArrow || (key.tab && key.shift) ? -1 : 1
          setQuestionIdx(
            prev =>
              (prev + delta + effectiveQuestions.length) %
              effectiveQuestions.length,
          )
          setFocusedOptionValue(null)
          event.stopImmediatePropagation()
        }
      }
    },
    { isActive: typingOther || effectiveQuestions.length > 1 },
  )

  return (
    <PermissionDialog
      title={
        effectiveQuestions.length > 1
          ? `Copilot has a question (${questionIdx + 1}/${effectiveQuestions.length})`
          : 'Copilot has a question'
      }
      color="suggestion"
      width={width}
      overlayId={`perm-${request.id}`}
      cancelContext="Settings"
      onCancel={
        !typingOther && questionIdx === 0 ? handleBackOrDismiss : undefined
      }
    >
      <Box flexDirection="column" gap={1}>
        {effectiveQuestions.length > 1 ? (
          <Box flexDirection="row" flexWrap="wrap" gap={1}>
            {effectiveQuestions.map((q, idx) => {
              const answered = Boolean(collectedAnswers[q.question])
              const active = idx === questionIdx
              return (
                <ThemedText
                  key={`${q.question}-${idx}`}
                  bold={active}
                  underline={active}
                  color={active ? 'suggestion' : answered ? 'success' : 'inactive'}
                >
                  {answered ? '✔ ' : '□ '}
                  {q.header ?? `Q${idx + 1}`}
                </ThemedText>
              )
            })}
          </Box>
        ) : current.header ? (
          <ThemedText color="suggestion" bold>
            [{current.header}]
          </ThemedText>
        ) : null}
        <ThemedText bold>{current.question}</ThemedText>
        {typingOther ? (
          <Box flexDirection="column" gap={1}>
            <Box flexDirection="row" gap={1}>
              <ThemedText bold color="suggestion">
                ❯ Answer:
              </ThemedText>
              <TextInput
                value={otherText}
                onChange={setOtherText}
                onSubmit={val => {
                  const clean = val.trim()
                  if (clean) {
                    const combined =
                      pendingMultiSelections.length > 0
                        ? [...pendingMultiSelections, clean].join(', ')
                        : clean
                    commitAnswer(combined)
                  }
                }}
                placeholder="Type your response…"
                isActive={true}
              />
            </Box>
            <ThemedText dimColor>
              Enter to submit · Esc to back to options
            </ThemedText>
          </Box>
        ) : current.multiSelect ? (
          <SelectMulti
            key={`multi-${questionIdx}`}
            options={selectOptions}
            onSubmit={vals => {
              if (vals.includes(OTHER_OPTION_VALUE)) {
                setPendingMultiSelections(
                  vals.filter(v => v !== OTHER_OPTION_VALUE),
                )
                setTypingOther(true)
                return
              }
              commitAnswer(vals.join(', '))
            }}
            onCancel={handleBackOrDismiss}
          />
        ) : (
          <Select
            key={`single-${questionIdx}`}
            options={selectOptions}
            onFocus={setFocusedOptionValue}
            onChange={choice => {
              if (choice === OTHER_OPTION_VALUE) {
                setTypingOther(true)
                return
              }
              commitAnswer(choice)
            }}
            onCancel={handleBackOrDismiss}
          />
        )}
        {!typingOther && focusedPreview ? (
          <Box paddingLeft={2} flexDirection="column">
            <ThemedText dimColor>{focusedPreview}</ThemedText>
          </Box>
        ) : null}
        {!typingOther && questionIdx > 0 ? (
          <ThemedText dimColor>
            <KeyboardShortcutHint shortcut="Esc" action="to previous question" />
          </ThemedText>
        ) : null}
      </Box>
    </PermissionDialog>
  )
}
