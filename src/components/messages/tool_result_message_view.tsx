import type { StructuredPatchHunk } from 'diff'
import { extname, relative } from 'path'
import React, { memo } from 'react'
import { Ansi } from '../../ink/components/ansi.js'
import { Box } from '../../ink/components/box.js'
import type { AnyTool } from '../../tool.js'
import type { ToolResultBlockParam } from '../../types/llm_ir.js'
import type { ProgressMessage } from '../../types/message.js'
import { getCwd } from '../../utilities/cwd.js'
import { ThemedText } from '../design_system/themed_text.js'
import { FallbackToolUseErrorMessage } from '../fallback_tool_use_error_message.js'
import { FallbackToolUseRejectedMessage } from '../fallback_tool_use_rejected_message.js'
import { FileEditToolUpdatedMessage } from '../file_edit_tool_updated_message.js'
import { FileEditToolUseRejectedMessage } from '../file_edit_tool_use_rejected_message.js'
import { HighlightedCode } from '../highlighted_code.js'
import { MessageResponse } from '../message_response.js'
import { NotebookEditToolUseRejectedMessage } from '../notebook_edit_tool_use_rejected_message.js'

export type ToolResultMessageViewProps = {
  toolName: string
  input: unknown
  result: ToolResultBlockParam
  toolUseResult?: unknown
  progressMessages?: ProgressMessage[]
  matchedTool?: AnyTool
  verbose?: boolean
  width?: number
}

const DEFAULT_MAX_LINES = 6

function extractResultText(result: ToolResultBlockParam): string {
  if (typeof result.content === 'string') return result.content
  if (Array.isArray(result.content)) {
    return result.content
      .map(block => (block.type === 'text' ? block.text : '[image]'))
      .join('\n')
  }
  return ''
}

function stripSandboxViolationTags(raw: string): string {
  return raw
    .replace(/<sandbox_violations>[\s\S]*?<\/sandbox_violations>/gi, '')
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, '')
    .trimEnd()
}

export const ToolResultMessageView = memo(function ToolResultMessageView({
  toolName,
  input,
  result,
  toolUseResult,
  progressMessages,
  matchedTool,
  verbose = false,
  width = 76,
}: ToolResultMessageViewProps): React.ReactNode {
  const text = stripSandboxViolationTags(extractResultText(result))
  const obj =
    input && typeof input === 'object'
      ? (input as Record<string, unknown>)
      : null

  if (result.is_error) {
    const lower = text.toLowerCase()
    const isRejected =
      lower.includes('rejected') ||
      lower.includes('denied') ||
      lower.includes('declined') ||
      lower.includes('interrupted by user')

    if (isRejected) {
      if (matchedTool?.renderToolUseRejectedMessage && obj) {
        const customRejected = matchedTool.renderToolUseRejectedMessage(
          obj as never,
          { columns: width, verbose },
        ) as React.ReactNode
        if (customRejected) {
          return <MessageResponse>{customRejected}</MessageResponse>
        }
      }
      if (
        (toolName === 'Edit' || toolName === 'FileEdit') &&
        typeof obj?.file_path === 'string'
      ) {
        return (
          <FileEditToolUseRejectedMessage
            filePath={obj.file_path}
            oldString={typeof obj.old_string === 'string' ? obj.old_string : ''}
            newString={typeof obj.new_string === 'string' ? obj.new_string : ''}
            reason={text}
            width={width}
          />
        )
      }
      if (
        toolName === 'NotebookEdit' &&
        typeof obj?.notebook_path === 'string'
      ) {
        return (
          <NotebookEditToolUseRejectedMessage
            notebookPath={obj.notebook_path}
            cellId={typeof obj.cell_id === 'string' ? obj.cell_id : undefined}
            reason={text}
          />
        )
      }
      return (
        <FallbackToolUseRejectedMessage toolName={toolName} reason={text} />
      )
    }

    if (matchedTool?.renderToolUseErrorMessage) {
      const customErr = matchedTool.renderToolUseErrorMessage(
        text || 'Tool failed',
        { verbose },
      ) as React.ReactNode
      if (customErr) {
        return <MessageResponse>{customErr}</MessageResponse>
      }
    }

    return (
      <FallbackToolUseErrorMessage
        message={text || 'Tool failed'}
        verbose={verbose}
      />
    )
  }

  // Tool-defined structured result renderer (AgentTool, MCPTool, LSPTool, SkillTool, etc.)
  if (matchedTool?.renderToolResultMessage && toolUseResult !== undefined) {
    const customNode = matchedTool.renderToolResultMessage(
      toolUseResult as never,
      (progressMessages ?? []) as never,
      { verbose, columns: width },
    ) as React.ReactNode
    if (customNode === null) return null
    if (customNode !== undefined) {
      return <MessageResponse>{customNode}</MessageResponse>
    }
  }

  const structuredData =
    toolUseResult && typeof toolUseResult === 'object'
      ? (toolUseResult as Record<string, unknown>)
      : null
  const realPatch = Array.isArray(structuredData?.structuredPatch)
    ? (structuredData.structuredPatch as StructuredPatchHunk[])
    : undefined

  // Successful FileEdit: show structured diff preview with real file line numbers
  if (
    (toolName === 'Edit' || toolName === 'FileEdit') &&
    typeof obj?.file_path === 'string' &&
    typeof obj.old_string === 'string' &&
    typeof obj.new_string === 'string'
  ) {
    return (
      <FileEditToolUpdatedMessage
        filePath={obj.file_path}
        oldString={obj.old_string}
        newString={obj.new_string}
        structuredPatch={realPatch}
        width={width}
      />
    )
  }

  // FileWrite: show structured diff on update, or syntax-highlighted Wrote N lines preview on create
  if (
    (toolName === 'Write' || toolName === 'FileWrite') &&
    typeof obj?.file_path === 'string' &&
    typeof obj.content === 'string'
  ) {
    if (realPatch && realPatch.length > 0) {
      return (
        <FileEditToolUpdatedMessage
          filePath={obj.file_path}
          oldString=""
          newString={obj.content}
          structuredPatch={realPatch}
          width={width}
        />
      )
    }
    const rawLines = obj.content.split('\n')
    const contentLines =
      rawLines.length > 1 && rawLines[rawLines.length - 1] === ''
        ? rawLines.slice(0, -1)
        : rawLines
    const previewLimit = verbose ? contentLines.length : 10
    const previewCode = contentLines.slice(0, previewLimit).join('\n')
    const hidden = contentLines.length - previewLimit
    const lang = extname(obj.file_path).replace(/^\./, '') || undefined
    const relWritePath =
      relative(getCwd(), obj.file_path) || obj.file_path
    return (
      <MessageResponse>
        <Box flexDirection="column">
          <ThemedText dimColor>
            Wrote <ThemedText bold>{contentLines.length}</ThemedText>{' '}
            {contentLines.length === 1 ? 'line' : 'lines'} to {relWritePath}
          </ThemedText>
          {obj.content.trim().length > 0 ? (
            <HighlightedCode
              code={previewCode}
              language={lang}
              width={Math.max(20, width - 6)}
            />
          ) : null}
          {hidden > 0 ? (
            <ThemedText dimColor>
              … +{hidden} more {hidden === 1 ? 'line' : 'lines'} (ctrl+o to
              expand)
            </ThemedText>
          ) : null}
        </Box>
      </MessageResponse>
    )
  }

  // NotebookEdit: show concise cell action + syntax-highlighted cell source
  if (toolName === 'NotebookEdit' && !verbose) {
    const editMode =
      typeof obj?.edit_mode === 'string' ? obj.edit_mode : 'replace'
    const cellId =
      typeof obj?.cell_id === 'string'
        ? obj.cell_id
        : typeof obj?.cell_number === 'number'
          ? `#${obj.cell_number}`
          : 'cell'
    const actionLabel =
      editMode === 'insert'
        ? `Inserted cell ${cellId}`
        : editMode === 'delete'
          ? `Deleted cell ${cellId}`
          : `Updated cell ${cellId}`
    const newSource =
      typeof obj?.new_source === 'string' ? obj.new_source : ''
    const previewLines = newSource.split('\n').slice(0, 8).join('\n')
    return (
      <MessageResponse>
        <Box flexDirection="column">
          <ThemedText dimColor>{actionLabel}</ThemedText>
          {editMode !== 'delete' && previewLines.trim() ? (
            <HighlightedCode
              code={previewLines}
              language={
                obj?.cell_type === 'markdown' ? 'md' : 'py'
              }
              width={Math.max(20, width - 6)}
            />
          ) : null}
        </Box>
      </MessageResponse>
    )
  }

  // WebFetch (compact mode): concise "Received X KB (200 OK)" summary
  if (toolName === 'WebFetch' && !verbose) {
    const rawBytes =
      typeof structuredData?.bytes === 'number'
        ? structuredData.bytes
        : Buffer.byteLength(text, 'utf8')
    const sizeStr =
      rawBytes >= 1024 * 1024
        ? `${(rawBytes / (1024 * 1024)).toFixed(1)} MB`
        : rawBytes >= 1024
          ? `${(rawBytes / 1024).toFixed(1)} KB`
          : `${rawBytes} B`
    const statusCode =
      typeof structuredData?.code === 'number' ? structuredData.code : 200
    const codeText =
      typeof structuredData?.codeText === 'string'
        ? ` ${structuredData.codeText}`
        : statusCode === 200
          ? ' OK'
          : ''
    return (
      <MessageResponse>
        <ThemedText dimColor>
          Received <ThemedText bold>{sizeStr}</ThemedText> ({statusCode}
          {codeText}) (ctrl+o to expand)
        </ThemedText>
      </MessageResponse>
    )
  }

  // WebSearch (compact mode): concise "Did 1 search" / result count summary
  if (toolName === 'WebSearch' && !verbose) {
    const durationSec =
      typeof structuredData?.durationSeconds === 'number'
        ? `${Math.max(1, Math.round(structuredData.durationSeconds))}s`
        : null
    return (
      <MessageResponse>
        <ThemedText dimColor>
          Did <ThemedText bold>1</ThemedText> search
          {durationSec ? ` in ${durationSec}` : ''} (ctrl+o to expand)
        </ThemedText>
      </MessageResponse>
    )
  }

  // EnterWorktree / ExitWorktree / Config concise summaries
  if (toolName === 'EnterWorktree' && !verbose) {
    const branch =
      typeof structuredData?.worktreeBranch === 'string'
        ? structuredData.worktreeBranch
        : typeof obj?.name === 'string'
          ? obj.name
          : ''
    return (
      <MessageResponse>
        <ThemedText dimColor>
          Switched to worktree
          {branch ? (
            <>
              {' '}
              on branch <ThemedText bold>{branch}</ThemedText>
            </>
          ) : null}
        </ThemedText>
      </MessageResponse>
    )
  }
  if (toolName === 'ExitWorktree' && !verbose) {
    return (
      <MessageResponse>
        <ThemedText dimColor>Exited worktree</ThemedText>
      </MessageResponse>
    )
  }
  if (toolName === 'Config' && !verbose) {
    const settingKey =
      typeof obj?.setting === 'string' ? obj.setting : 'setting'
    const isSet = obj?.value !== undefined
    return (
      <MessageResponse>
        <ThemedText dimColor>
          {isSet ? `Updated ${settingKey}` : `Read ${settingKey}`}
        </ThemedText>
      </MessageResponse>
    )
  }

  // FileRead (compact mode): concise "Read N lines" summary instead of raw cat -n dump
  if ((toolName === 'Read' || toolName === 'FileRead') && !verbose) {
    const fileObj =
      structuredData?.file && typeof structuredData.file === 'object'
        ? (structuredData.file as Record<string, unknown>)
        : null
    const readType = structuredData?.type
    if (readType === 'image') {
      const byteSize =
        typeof fileObj?.originalSize === 'number'
          ? ` (${(fileObj.originalSize / 1024).toFixed(1)} KB)`
          : ''
      return (
        <MessageResponse>
          <ThemedText dimColor>Read image{byteSize}</ThemedText>
        </MessageResponse>
      )
    }
    if (readType === 'pdf') {
      const byteSize =
        typeof fileObj?.originalSize === 'number'
          ? ` (${(fileObj.originalSize / 1024).toFixed(1)} KB)`
          : ''
      return (
        <MessageResponse>
          <ThemedText dimColor>Read PDF document{byteSize}</ThemedText>
        </MessageResponse>
      )
    }
    if (
      readType === 'notebook' ||
      (typeof obj?.file_path === 'string' && obj.file_path.endsWith('.ipynb'))
    ) {
      const cells = Array.isArray(structuredData?.cells)
        ? structuredData.cells.length
        : undefined
      if (cells !== undefined) {
        return (
          <MessageResponse>
            <ThemedText dimColor>
              Read <ThemedText bold>{cells}</ThemedText>{' '}
              {cells === 1 ? 'cell' : 'cells'}
            </ThemedText>
          </MessageResponse>
        )
      }
    }
    if (readType === 'file_unchanged') {
      return (
        <MessageResponse>
          <ThemedText dimColor>Unchanged since last read</ThemedText>
        </MessageResponse>
      )
    }
    const lineCount =
      typeof fileObj?.numLines === 'number'
        ? fileObj.numLines
        : text
          ? text.split('\n').length
          : 0
    return (
      <MessageResponse>
        <ThemedText dimColor>
          Read <ThemedText bold>{lineCount}</ThemedText>{' '}
          {lineCount === 1 ? 'line' : 'lines'}
        </ThemedText>
      </MessageResponse>
    )
  }

  // Glob / Grep (compact mode): concise "Found N files/lines" summary
  if ((toolName === 'Glob' || toolName === 'Grep') && !verbose) {
    const numFiles =
      typeof structuredData?.numFiles === 'number'
        ? structuredData.numFiles
        : undefined
    const numLines =
      typeof structuredData?.numLines === 'number'
        ? structuredData.numLines
        : undefined
    const nonEmptyLines = text
      ? text
          .split('\n')
          .filter(
            l =>
              l.trim().length > 0 &&
              !l.startsWith('No files found') &&
              !l.startsWith('No matches found'),
          )
      : []
    const grepMode =
      typeof obj?.output_mode === 'string' ? obj.output_mode : undefined
    const isFileListMode =
      toolName === 'Glob' ||
      grepMode === 'files_with_matches' ||
      (grepMode === undefined && numFiles !== undefined && numLines === undefined)
    const count = isFileListMode
      ? (numFiles ?? nonEmptyLines.length)
      : (numLines ?? numFiles ?? nonEmptyLines.length)
    const unit = isFileListMode
      ? count === 1
        ? 'file'
        : 'files'
      : count === 1
        ? 'line'
        : 'lines'
    return (
      <MessageResponse>
        <ThemedText dimColor>
          Found <ThemedText bold>{count}</ThemedText> {unit}
          {count > 0 ? ' (ctrl+o to expand)' : ''}
        </ThemedText>
      </MessageResponse>
    )
  }

  if (
    (toolName === 'Bash' || toolName === 'PowerShell') &&
    typeof structuredData?.backgroundTaskId === 'string'
  ) {
    return (
      <MessageResponse>
        <ThemedText dimColor>
          Running in the background (↓ to manage)
        </ThemedText>
      </MessageResponse>
    )
  }

  if (!text) {
    return (
      <MessageResponse>
        <ThemedText dimColor>(No output)</ThemedText>
      </MessageResponse>
    )
  }

  const lines = text.split('\n')
  const limit = verbose ? lines.length : DEFAULT_MAX_LINES
  const visible = lines.slice(0, limit)
  const hiddenCount = lines.length - visible.length
  const isShellTool = toolName === 'Bash' || toolName === 'PowerShell'

  return (
    <MessageResponse>
      <Box flexDirection="column">
        {visible.map((line, i) =>
          isShellTool ? (
            <Ansi key={i} dimColor={!verbose}>
              {line}
            </Ansi>
          ) : (
            <ThemedText key={i} dimColor={!verbose}>
              {line}
            </ThemedText>
          ),
        )}
        {hiddenCount > 0 ? (
          <ThemedText dimColor>
            … +{hiddenCount} more {hiddenCount === 1 ? 'line' : 'lines'} (ctrl+o
            to expand)
          </ThemedText>
        ) : null}
      </Box>
    </MessageResponse>
  )
})
