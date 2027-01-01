/**
 * Ink TUI rendering hooks for `LSPTool`.
 */

import { isAbsolute, relative } from 'path'
import React from 'react'
import { ThemedText } from '../../components/design_system/themed_text.js'
import { FallbackToolUseErrorMessage } from '../../components/fallback_tool_use_error_message.js'
import { MessageResponse } from '../../components/message_response.js'
import { getCwd } from '../../utilities/cwd.js'
import type { LspToolInput, LspToolOutput } from './schemas.js'
import { getSymbolAtPosition } from './symbol_context.js'

/**
 * Renders the target operation, relative file path, 1-based coordinates, and resolved symbol token.
 */
export function renderLspToolUseMessage(
  input: Partial<LspToolInput>,
): React.ReactNode {
  if (!input.operation || !input.filePath) {
    return null
  }
  const symbol =
    input.line && input.character
      ? getSymbolAtPosition(input.filePath, input.line - 1, input.character - 1)
      : null
  const relPath = (() => {
    try {
      const r = relative(getCwd(), input.filePath)
      return r && !r.startsWith('..') && !isAbsolute(r) ? r : input.filePath
    } catch {
      return input.filePath
    }
  })()
  const parts = [`operation: "${input.operation}"`]
  if (symbol) parts.push(`symbol: "${symbol}"`)
  parts.push(
    `in: "${relPath}${input.line ? `:${input.line}` : ''}"`,
  )
  return <ThemedText>{parts.join(', ')}</ThemedText>
}

/**
 * Renders the operation-aware result count summary for `LSPTool`.
 */
export function renderLspToolResultMessage(
  output: LspToolOutput,
): React.ReactNode {
  const noun = (() => {
    switch (output.operation) {
      case 'goToDefinition':
        return output.resultCount === 1 ? 'definition' : 'definitions'
      case 'findReferences':
        return output.resultCount === 1 ? 'reference' : 'references'
      case 'goToImplementation':
        return output.resultCount === 1 ? 'implementation' : 'implementations'
      case 'documentSymbol':
      case 'workspaceSymbol':
        return output.resultCount === 1 ? 'symbol' : 'symbols'
      default:
        return output.resultCount === 1 ? 'result' : 'results'
    }
  })()
  const countInfo =
    output.operation === 'hover' && output.result.trim().length > 0
      ? 'Hover info available'
      : output.resultCount !== undefined
        ? `Found ${output.resultCount} ${noun}${output.fileCount ? ` across ${output.fileCount} ${output.fileCount === 1 ? 'file' : 'files'}` : ''}`
        : output.result.split('\n')[0] ?? 'Done'
  return (
    <MessageResponse>
      <ThemedText dimColor>{countInfo}</ThemedText>
    </MessageResponse>
  )
}

/**
 * Renders an LSP tool error message.
 */
export function renderLspToolErrorMessage(result: unknown): React.ReactNode {
  const text =
    typeof result === 'string'
      ? result
      : result instanceof Error
        ? result.message
        : String(result)
  return <FallbackToolUseErrorMessage message={text} />
}
