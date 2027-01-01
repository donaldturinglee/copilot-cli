import type { UUID } from 'crypto'
import { writeFileSync } from 'fs'
import { resolve } from 'path'
import React, { useState } from 'react'
import { getSessionId } from '../bootstrap/state.js'
import {
  AddWorkspaceDirectoryDialog,
  validateWorkspaceDirectoryCandidate,
} from '../components/add_directory_dialog.js'
import { BtwSideQuestion } from '../components/btw_side_question.js'
import {
  collectRecentAssistantTexts,
  CopyPicker,
  copyTextWithFileFallback,
  extractCodeBlocksFromMarkdown,
} from '../components/copy_picker.js'
import { Select } from '../components/custom_select/select.js'
import { Dialog } from '../components/design_system/dialog.js'
import { ThemedText } from '../components/design_system/themed_text.js'
import { ExportDialog } from '../components/export_dialog.js'
import { Markdown } from '../components/markdown.js'
import { MemoryFileSelector } from '../components/memory/memory_file_selector.js'
import { persistPermissionUpdates } from '../components/permissions/permission_persistence.js'
import { TextInput } from '../components/text_input.js'
import { Box } from '../ink/components/box.js'
import { ResumeConversation } from '../screens/resume_conversation.js'
import { resetMicrocompactState } from '../services/compact/micro_compact.js'
import { resetAllLspDiagnosticState } from '../services/lsp/lsp_diagnostic_registry.js'
import { resetLastMemoryMessageUuid } from '../services/session_memory/session_memory.js'
import { resetSessionMemoryState } from '../services/session_memory/session_memory_utils.js'
import type { AppState } from '../state/app_state_store.js'
import type {
  Command,
  CommandResultDisplay,
  LocalJsxCommandContext,
} from '../types/command.js'
import type { Tool } from '../types/forward.js'
import type { LogOption } from '../types/logs.js'
import type { Message } from '../types/message.js'
import { renderAnsiToPng } from '../utilities/ansi_to_png.js'
import { renderAnsiToSvg } from '../utilities/ansi_to_svg.js'
import { getGlobalConfig } from '../utilities/config.js'
import { getCwd } from '../utilities/cwd.js'
import { openFileInExternalEditor } from '../utilities/editor.js'
import { renderTranscriptMarkdown } from '../utilities/export_renderer.js'
import { createEmptyFileHistoryState } from '../utilities/file_history.js'
import { applyPermissionUpdates } from '../utilities/permissions/permission_update.js'
import { getPlan, getPlanFilePath } from '../utilities/plans.js'
import { forkConversationSession } from '../utilities/session_branch.js'
import {
  loadMessageLogs,
  saveCustomTitle,
  saveTag,
} from '../utilities/session_storage.js'
import { parseSideQuestion } from '../utilities/side_question.js'
import {
  makeLocalCommand,
  makeLocalJsxCommand,
  makePromptCommand,
} from './registry.js'
import { rewindCommand } from './rewind/index.js'

export type CommandRuntimeHooks = {
  getAppState?: () => AppState
  setAppState?: (updater: (prev: AppState) => AppState) => void
  onRequestExit?: () => void
  onToggleVim?: (explicit?: boolean) => boolean
  getSavedLogs?: () => LogOption[]
  getSessionTitle?: () => string | undefined
  setSessionTitle?: (title: string) => void
  getSessionTags?: () => readonly string[]
  addSessionTag?: (tag: string) => void
  removeSessionTag?: (tag: string) => void
  copyToClipboard?: (text: string) => boolean
  getAllCommands?: () => Command[]
  getTools?: () => readonly Tool[]
  onResumeSession?: LocalJsxCommandContext['resume']
  openMessageSelector?: () => void
  openCommandOverlay?: (element: React.ReactNode) => void
  closeCommandOverlay?: (
    result?: string,
    options?: { display?: CommandResultDisplay },
  ) => void
}

export function getCommandRuntime(
  context: LocalJsxCommandContext,
): CommandRuntimeHooks {
  return context as unknown as CommandRuntimeHooks
}

function deriveAutoSessionTitle(messages: readonly Message[]): string | null {
  for (const msg of messages) {
    if (msg.type !== 'user' || msg.isMeta) continue
    const content = msg.message.content
    const raw =
      typeof content === 'string'
        ? content
        : Array.isArray(content)
          ? content
              .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
              .map(b => b.text)
              .join(' ')
          : ''
    const cleaned = raw.replace(/\s+/g, ' ').trim()
    if (cleaned) {
      return cleaned.length > 48 ? `${cleaned.slice(0, 47)}\u2026` : cleaned
    }
  }
  return null
}

function sanitizeTagText(raw: string): string {
  return raw
    .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\uFEFF]/g, '')
    .trim()
    .replace(/^#+/, '')
}

function TagInputDialog({
  currentTags,
  onAddTag,
  onCancel,
}: {
  currentTags: readonly string[]
  onAddTag: (tag: string) => void
  onCancel: () => void
}): React.ReactNode {
  const [val, setVal] = useState('')
  return (
    <Dialog
      title="Session Tag (/tag)"
      subtitle={
        currentTags.length > 0
          ? `Current tags: ${currentTags.map(t => `#${t}`).join(', ')}`
          : 'Attach a searchable #tag to this session'
      }
      overlayId="tag-input-dialog"
      onCancel={onCancel}
    >
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="row" gap={1}>
          <ThemedText bold color="suggestion">
            ❯ #
          </ThemedText>
          <TextInput
            value={val}
            onChange={setVal}
            onSubmit={submitted => {
              const cleaned = sanitizeTagText(submitted)
              if (cleaned) onAddTag(cleaned)
              else onCancel()
            }}
            placeholder="e.g. auth-refactor or bugfix"
            isActive={true}
            viewportWidth={48}
          />
        </Box>
      </Box>
    </Dialog>
  )
}

export const SESSION_COMMANDS: Command[] = [
  makeLocalCommand({
    name: 'clear',
    aliases: ['reset', 'new'],
    description: 'Clear conversation history and start a fresh session',
    call: async (_args, context) => {
      context.setMessages(() => [])
      resetSessionMemoryState()
      resetLastMemoryMessageUuid()
      resetMicrocompactState()
      resetAllLspDiagnosticState()
      getCommandRuntime(context).setAppState?.(prev => ({
        ...prev,
        fileHistory: createEmptyFileHistoryState(),
      }))
      return { type: 'text', value: 'Conversation cleared.' }
    },
  }),

  makeLocalJsxCommand({
    name: 'resume',
    description: 'Resume a previous saved conversation session',
    call: async (onDone, context) => {
      const runtime = getCommandRuntime(context)
      const logs =
        runtime.getSavedLogs?.() ?? (await loadMessageLogs().catch(() => []))
      return (
        <ResumeConversation
          logs={logs}
          onSelect={log => {
            const finish = () =>
              onDone(
                `Resumed session: ${log.customTitle ?? log.summary ?? log.firstPrompt}`,
              )
            if (context.resume) {
              const sid = (log.sessionId ??
                '00000000-0000-4000-8000-000000000000') as `${string}-${string}-${string}-${string}-${string}`
              void Promise.resolve(
                context.resume(sid, log, 'slash_command_picker'),
              )
                .then(finish)
                .catch(finish)
            } else {
              finish()
            }
          }}
          onCancel={() => onDone(undefined, { display: 'skip' })}
        />
      )
    },
  }),

  makeLocalCommand({
    name: 'branch',
    aliases: ['fork'],
    description: 'Branch the current conversation into a new fork',
    argumentHint: '[name]',
    call: async (args, context) => {
      const forked = await forkConversationSession({
        messages: context.messages,
        branchName: args.trim() || undefined,
        parentSessionId: getSessionId(),
        switchToFork: true,
      })
      const runtime = getCommandRuntime(context)
      runtime.setSessionTitle?.(forked.branchTitle)
      return {
        type: 'text',
        value: `Created conversation branch "${forked.branchTitle}" (${forked.branchSessionId}, ${forked.messageCount} messages preserved).`,
      }
    },
  }),

  rewindCommand,

  makeLocalCommand({
    name: 'rename',
    description: 'Rename the current conversation session (auto-generates if omitted)',
    argumentHint: '[title]',
    call: async (args, context) => {
      let title = args.trim()
      if (!title) {
        const generated = deriveAutoSessionTitle(context.messages)
        if (!generated) {
          return {
            type: 'text',
            value:
              'Could not generate a name: no conversation context yet. Usage: /rename <new session title>',
          }
        }
        title = generated
      }
      const runtime = getCommandRuntime(context)
      runtime.setSessionTitle?.(title)
      runtime.setAppState?.(prev => {
        const prevCtx = (
          prev.standaloneAgentContext &&
          typeof prev.standaloneAgentContext === 'object'
            ? prev.standaloneAgentContext
            : {}
        ) as Record<string, unknown>
        return {
          ...prev,
          standaloneAgentContext: {
            ...prevCtx,
            name: title,
          },
        }
      })
      void saveCustomTitle(getSessionId() as UUID, title).catch(() => {})
      return { type: 'text', value: `Session renamed to "${title}".` }
    },
  }),

  makeLocalJsxCommand({
    name: 'tag',
    description: 'Attach or remove a searchable #tag on the current session',
    argumentHint: '[tag]',
    call: async (onDone, context, args) => {
      const runtime = getCommandRuntime(context)
      const currentTags = runtime.getSessionTags?.() ?? []
      const normalized = sanitizeTagText(args)

      const commitAddTag = (tag: string) => {
        runtime.addSessionTag?.(tag)
        void saveTag(getSessionId() as UUID, tag).catch(() => {})
        onDone(`Tagged session with #${tag}.`)
      }

      if (!normalized) {
        return (
          <TagInputDialog
            currentTags={currentTags}
            onAddTag={commitAddTag}
            onCancel={() => onDone(undefined, { display: 'skip' })}
          />
        )
      }

      if (currentTags.includes(normalized)) {
        return (
          <Dialog
            title="Remove tag?"
            subtitle={`Current tag: #${normalized}`}
            color="warning"
            overlayId="confirm-remove-tag"
            onCancel={() => onDone(undefined, { display: 'skip' })}
          >
            <Box flexDirection="column" gap={1}>
              <ThemedText>
                This will remove #{normalized} from the current session.
              </ThemedText>
              <Select<'yes' | 'no'>
                options={[
                  { label: 'Yes, remove tag', value: 'yes' },
                  { label: 'No, keep tag', value: 'no' },
                ]}
                onChange={choice => {
                  if (choice === 'yes') {
                    const remaining = currentTags.filter(t => t !== normalized)
                    runtime.removeSessionTag?.(normalized)
                    void saveTag(
                      getSessionId() as UUID,
                      remaining[remaining.length - 1] ?? '',
                    ).catch(() => {})
                    onDone(`Removed tag #${normalized} from session.`)
                  } else {
                    onDone(undefined, { display: 'skip' })
                  }
                }}
                onCancel={() => onDone(undefined, { display: 'skip' })}
              />
            </Box>
          </Dialog>
        )
      }

      commitAddTag(normalized)
      return null
    },
  }),

  makeLocalJsxCommand({
    name: 'export',
    description: 'Export the current conversation transcript to Markdown, SVG, or PNG',
    argumentHint: '[filename.md | filename.svg | filename.png]',
    call: async (onDone, context, args) => {
      const target = args.trim()
      if (target) {
        const outPath = resolve(getCwd(), target)
        try {
          const md = renderTranscriptMarkdown(context.messages)
          const lower = outPath.toLowerCase()
          if (lower.endsWith('.svg')) {
            const svg = renderAnsiToSvg(md, { title: 'Copilot CLI Transcript' })
            writeFileSync(outPath, svg, 'utf8')
          } else if (lower.endsWith('.png')) {
            const png = renderAnsiToPng(md)
            writeFileSync(outPath, png)
          } else {
            writeFileSync(outPath, md, 'utf8')
          }
          onDone(`Exported transcript to ${outPath}`)
        } catch (err) {
          onDone(
            `Failed to export transcript: ${err instanceof Error ? err.message : String(err)}`,
          )
        }
        return null
      }
      return (
        <ExportDialog
          messages={context.messages}
          onDone={summary => onDone(summary)}
          onCancel={() => onDone(undefined, { display: 'skip' })}
        />
      )
    },
  }),

  makeLocalJsxCommand({
    name: 'copy',
    description: 'Copy a code block or the full assistant response to clipboard',
    argumentHint: '[N]',
    call: async (onDone, context, args) => {
      const runtime = getCommandRuntime(context)
      const texts = collectRecentAssistantTexts(context.messages)
      if (texts.length === 0) {
        onDone('No assistant response to copy yet.')
        return null
      }

      let age = 0
      const trimmed = args.trim()
      if (trimmed) {
        const n = Number(trimmed)
        if (!Number.isInteger(n) || n < 1) {
          onDone(
            `Usage: /copy [N] where N is 1 (latest), 2, 3, … Got: ${trimmed}`,
          )
          return null
        }
        if (n > texts.length) {
          onDone(
            `Only ${texts.length} assistant ${texts.length === 1 ? 'message' : 'messages'} available to copy.`,
          )
          return null
        }
        age = n - 1
      }

      const fullText = texts[age]!
      const codeBlocks = extractCodeBlocksFromMarkdown(fullText)
      const alwaysFull = Boolean(getGlobalConfig().copyFullResponse)

      if (codeBlocks.length === 0 || alwaysFull) {
        const summary = await copyTextWithFileFallback(
          fullText,
          'response.md',
          runtime.copyToClipboard,
        )
        onDone(summary)
        return null
      }

      return (
        <CopyPicker
          fullText={fullText}
          codeBlocks={codeBlocks}
          copyToClipboard={runtime.copyToClipboard}
          onDone={onDone}
        />
      )
    },
  }),

  makeLocalJsxCommand({
    name: 'btw',
    description: 'Ask a quick ephemeral side question without polluting context',
    argumentHint: '<question>',
    immediate: true,
    call: async (onDone, context, args) => {
      const req = parseSideQuestion(args)
      if (!req) {
        onDone('Usage: /btw <quick side question>', { display: 'system' })
        return null
      }
      const state = getCommandRuntime(context).getAppState?.()
      const activeModel =
        state?.mainLoopModelForSession ?? state?.mainLoopModel ?? undefined
      return (
        <BtwSideQuestion
          question={req.question}
          messages={context.messages}
          model={typeof activeModel === 'string' ? activeModel : undefined}
          onDone={onDone}
        />
      )
    },
  }),

  makeLocalCommand({
    name: 'exit',
    aliases: ['quit'],
    description: 'Exit the interactive Copilot CLI session',
    immediate: true,
    call: async (_args, context) => {
      getCommandRuntime(context).onRequestExit?.()
      return { type: 'text', value: 'Goodbye!' }
    },
  }),

  makeLocalJsxCommand({
    name: 'add-dir',
    description: 'Grant read/write workspace access to an additional directory',
    argumentHint: '[path]',
    call: async (onDone, context, args) => {
      const runtime = getCommandRuntime(context)
      const rawDir = args.trim()

      const commitAddDir = (resolvedDir: string, remember: boolean) => {
        const destination = remember ? 'localSettings' : 'session'
        const update = {
          type: 'addDirectories' as const,
          directories: [resolvedDir],
          destination: destination as 'localSettings' | 'session',
        }
        runtime.setAppState?.(prev => ({
          ...prev,
          toolPermissionContext: applyPermissionUpdates(
            prev.toolPermissionContext,
            [update],
          ),
        }))
        if (remember) {
          persistPermissionUpdates([update])
          onDone(
            `Added ${resolvedDir} as a working directory and saved to local settings · /permissions to manage`,
          )
        } else {
          onDone(
            `Added ${resolvedDir} as a working directory for this session · /permissions to manage`,
          )
        }
      }

      if (rawDir) {
        const check = validateWorkspaceDirectoryCandidate(rawDir, getCwd())
        if (!check.ok) {
          onDone(check.error)
          return null
        }
      }

      return (
        <AddWorkspaceDirectoryDialog
          initialPath={rawDir}
          cwd={getCwd()}
          onAddDirectory={commitAddDir}
          onCancel={cancelledPath =>
            onDone(
              cancelledPath
                ? `Did not add ${cancelledPath} as a working directory.`
                : 'Did not add a working directory.',
              { display: 'system' },
            )
          }
        />
      )
    },
  }),

  makePromptCommand({
    name: 'init',
    description: 'Initialize a INSTRUCTIONS.md project guide for this repo',
    template:
      'Analyze this repository structure, build/test commands, and conventions, then propose a concise project guide (INSTRUCTIONS.md) covering architecture, key workflows, and gotchas.',
  }),

  makeLocalJsxCommand({
    name: 'plan',
    description: 'Enter read-only Plan Mode or view the active session plan',
    argumentHint: '[goal]',
    call: async (onDone, context, args) => {
      const runtime = getCommandRuntime(context)
      const currentMode =
        runtime.getAppState?.().toolPermissionContext.mode ?? 'default'
      const goal = args.trim()

      if (currentMode !== 'plan') {
        runtime.setAppState?.(prev => ({
          ...prev,
          toolPermissionContext: {
            ...prev.toolPermissionContext,
            mode: 'plan',
          },
        }))
        if (goal && goal !== 'open') {
          onDone(`Enabled plan mode for: ${goal}`, {
            nextInput: goal,
            submitNextInput: true,
          })
        } else {
          onDone('Enabled plan mode (read-only analysis until plan is approved).')
        }
        return null
      }

      // Already in plan mode: display active plan if written, or allow starting a goal
      if (goal && goal !== 'open') {
        onDone(undefined, {
          display: 'skip',
          nextInput: goal,
          submitNextInput: true,
        })
        return null
      }

      const planContent = getPlan()
      const planPath = getPlanFilePath()
      if (!planContent) {
        onDone('Already in plan mode. No plan written yet.')
        return null
      }

      return (
        <Dialog
          title="Current Plan (/plan)"
          subtitle={planPath}
          overlayId="plan-display"
          dismissOnEnter={true}
          onCancel={() => onDone(undefined, { display: 'skip' })}
        >
          <Markdown>{planContent}</Markdown>
        </Dialog>
      )
    },
  }),

  makeLocalJsxCommand({
    name: 'memory',
    description: 'Inspect and configure project instructions and persistent memory',
    call: async onDone => (
      <MemoryFileSelector
        onSelect={selectedPath => {
          const opened = openFileInExternalEditor(selectedPath, {
            createIfMissing: true,
            initialContent: '# Instructions\n\n',
          })
          if (opened.ok) {
            onDone(`Opened ${selectedPath} in editor.`)
          } else {
            onDone(`Memory path: ${selectedPath}`)
          }
        }}
        onOpenFolder={folderPath => onDone(`Memory folder: ${folderPath}`)}
        onCancel={() => onDone(undefined, { display: 'skip' })}
      />
    ),
  }),
]
