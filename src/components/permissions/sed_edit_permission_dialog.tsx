import { readFileSync, statSync } from 'fs'
import React, { useCallback, useMemo, useState } from 'react'
import { Box } from '../../ink/components/box.js'
import { parseSedCommand } from '../../tools/bash_tool/sed_edit_parser.js'
import { expandPath } from '../../utilities/path.js'
import { permissionRuleValueToString } from '../../utilities/permissions/permission_rule_parser.js'
import { Select } from '../custom_select/select.js'
import { ThemedBox } from '../design_system/themed_box.js'
import { ThemedText } from '../design_system/themed_text.js'
import { FileEditToolDiff } from '../file_edit_tool_diff.js'
import { PermissionDialog } from './permission_dialog.js'
import {
  buildAlwaysAllowRuleForTool,
  buildAlwaysAllowUpdate,
} from './permission_persistence.js'
import type { PermissionDialogProps } from './types.js'

const MAX_PREVIEW_FILE_BYTES = 256 * 1024

interface ParsedSubstitutionExpr {
  startLine?: number
  endLine?: number | '$'
  addressRegex?: RegExp
  regex: RegExp
  replacement: string
}

function unescapeSedSegment(raw: string, delimiter: string): string {
  let out = ''
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '\\' && i + 1 < raw.length) {
      const next = raw[i + 1]!
      if (next === delimiter) {
        out += delimiter
        i++
        continue
      }
      if (next === 'n') {
        out += '\n'
        i++
        continue
      }
      if (next === 't') {
        out += '\t'
        i++
        continue
      }
    }
    out += raw[i]!
  }
  return out
}

function splitDelimitedParts(
  body: string,
  delimiter: string,
): [string, string, string] | null {
  const parts: string[] = []
  let current = ''
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!
    if (ch === '\\' && i + 1 < body.length) {
      current += ch + body[i + 1]!
      i++
      continue
    }
    if (ch === delimiter && parts.length < 2) {
      parts.push(current)
      current = ''
      continue
    }
    current += ch
  }
  if (parts.length !== 2) {
    return null
  }
  return [parts[0]!, parts[1]!, current]
}

function parseSedSubstitution(expr: string): ParsedSubstitutionExpr | null {
  let rest = expr.trim()
  let startLine: number | undefined
  let endLine: number | '$' | undefined
  let addressRegex: RegExp | undefined

  const rangeMatch = rest.match(/^(\d+)(?:,(\d+|\$))?\s*(s[\s\S]*)$/)
  if (rangeMatch) {
    startLine = Number.parseInt(rangeMatch[1]!, 10)
    if (rangeMatch[2] === '$') {
      endLine = '$'
    } else if (rangeMatch[2] !== undefined) {
      endLine = Number.parseInt(rangeMatch[2], 10)
    } else {
      endLine = startLine
    }
    rest = rangeMatch[3]!
  } else {
    const addrMatch = rest.match(/^\/([^/\\]*(?:\\.[^/\\]*)*)\/\s*(s[\s\S]*)$/)
    if (addrMatch) {
      try {
        addressRegex = new RegExp(addrMatch[1]!)
      } catch {
        return null
      }
      rest = addrMatch[2]!
    }
  }

  if (!rest.startsWith('s') || rest.length < 4) {
    return null
  }
  const delimiter = rest[1]!
  if (/\s/.test(delimiter) || delimiter === '\\') {
    return null
  }

  const split = splitDelimitedParts(rest.slice(2), delimiter)
  if (!split) {
    return null
  }

  const [rawPat, rawRep, rawFlags] = split
  if (/[eEwW]/.test(rawFlags) || !/^[giIp0-9]*$/.test(rawFlags)) {
    return null
  }

  let jsFlags = ''
  if (rawFlags.includes('g')) jsFlags += 'g'
  if (rawFlags.includes('i') || rawFlags.includes('I')) jsFlags += 'i'

  const normalizedPat = unescapeSedSegment(rawPat, delimiter)
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\+/g, '+')
    .replace(/\\\?/g, '?')

  let regex: RegExp
  try {
    regex = new RegExp(normalizedPat, jsFlags)
  } catch {
    return null
  }

  const replacement = unescapeSedSegment(rawRep, delimiter)
    .replace(/\$/g, '$$$$')
    .replace(/(?<!\\)&/g, '$&')
    .replace(/\\&/g, '&')
    .replace(/\\([1-9])/g, '$$$1')

  return {
    startLine,
    endLine,
    addressRegex,
    regex,
    replacement,
  }
}

function applySingleSedStatement(
  lines: string[],
  statement: string,
): string[] | null {
  const trimmed = statement.trim()
  if (!trimmed) return lines

  // Line or range deletion: `Nd`, `$d`, `N,Md`, `/pat/d`
  const lineDelMatch = trimmed.match(/^(\d+|\$)(?:,(\d+|\$))?\s*d$/)
  if (lineDelMatch) {
    const total = lines.length
    const start =
      lineDelMatch[1] === '$' ? total : Number.parseInt(lineDelMatch[1]!, 10)
    const end =
      lineDelMatch[2] === undefined
        ? start
        : lineDelMatch[2] === '$'
          ? total
          : Number.parseInt(lineDelMatch[2], 10)
    return lines.filter((_, idx) => {
      const lineNo = idx + 1
      return lineNo < start || lineNo > end
    })
  }

  const regexDelMatch = trimmed.match(/^\/([^/\\]*(?:\\.[^/\\]*)*)\/\s*d$/)
  if (regexDelMatch) {
    try {
      const re = new RegExp(regexDelMatch[1]!)
      return lines.filter(line => !re.test(line))
    } catch {
      return null
    }
  }

  const sub = parseSedSubstitution(trimmed)
  if (!sub) {
    return null
  }

  const total = lines.length
  return lines.map((line, idx) => {
    const lineNo = idx + 1
    if (sub.startLine !== undefined) {
      const end = sub.endLine === '$' ? total : (sub.endLine ?? sub.startLine)
      if (lineNo < sub.startLine || lineNo > end) {
        return line
      }
    }
    if (sub.addressRegex && !sub.addressRegex.test(line)) {
      return line
    }
    return line.replace(sub.regex, sub.replacement)
  })
}

/**
 * Simulates in-memory line edits for common `sed -i` substitution and line
 * deletion scripts so users can inspect a live diff before approving.
 */
export function simulateSedEditContent(
  originalContent: string,
  scripts: readonly string[],
): string | null {
  if (scripts.length === 0) return null

  const hadTrailingNewline = originalContent.endsWith('\n')
  const normalized = originalContent.replace(/\r\n/g, '\n')
  let lines = hadTrailingNewline
    ? normalized.slice(0, -1).split('\n')
    : normalized.length === 0
      ? []
      : normalized.split('\n')

  for (const script of scripts) {
    const statements = script
      .split(';')
      .map(s => s.trim())
      .filter(Boolean)
    if (statements.length === 0) return null
    for (const stmt of statements) {
      const updated = applySingleSedStatement(lines, stmt)
      if (updated === null) {
        return null
      }
      lines = updated
    }
  }

  const joined = lines.join('\n')
  return hadTrailingNewline && lines.length > 0 ? `${joined}\n` : joined
}

interface SedFilePreview {
  rawPath: string
  resolvedPath: string
  oldContent: string | null
  newContent: string | null
  note?: string
}

function buildSedFilePreviews(
  files: readonly string[],
  scripts: readonly string[],
): SedFilePreview[] {
  return files.map(rawPath => {
    const resolvedPath = expandPath(rawPath)
    try {
      const st = statSync(resolvedPath)
      if (!st.isFile()) {
        return {
          rawPath,
          resolvedPath,
          oldContent: null,
          newContent: null,
          note: 'Target is not a regular file.',
        }
      }
      if (st.size > MAX_PREVIEW_FILE_BYTES) {
        return {
          rawPath,
          resolvedPath,
          oldContent: null,
          newContent: null,
          note: 'File too large for inline sed diff preview.',
        }
      }
      const oldContent = readFileSync(resolvedPath, 'utf8').replace(/\r\n/g, '\n')
      const newContent = simulateSedEditContent(oldContent, scripts)
      return {
        rawPath,
        resolvedPath,
        oldContent,
        newContent,
        ...(newContent === null
          ? { note: 'Complex sed script cannot be simulated statically.' }
          : oldContent === newContent
            ? { note: 'No matching lines modified in target file.' }
            : {}),
      }
    } catch {
      return {
        rawPath,
        resolvedPath,
        oldContent: null,
        newContent: null,
        note: 'Target file is not readable on disk.',
      }
    }
  })
}

export function SedEditPermissionDialog({
  request,
  width = 76,
  onResolve,
}: PermissionDialogProps): React.ReactNode {
  const command =
    typeof request.input.command === 'string' ? request.input.command : ''
  const parsed = useMemo(() => parseSedCommand(command), [command])
  const previews = useMemo(
    () => buildSedFilePreviews(parsed.files, parsed.scripts),
    [parsed.files, parsed.scripts],
  )

  const [feedback, setFeedback] = useState('')
  const toolName = request.toolName || 'Bash'
  const ruleLabel = permissionRuleValueToString(
    buildAlwaysAllowRuleForTool(toolName, request.input),
  )
  const allowSessionEdits = useCallback(() => {
    onResolve({
      behavior: 'allow',
      updatedPermissions: [
        { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
      ],
    })
  }, [onResolve])

  return (
    <PermissionDialog
      title="Sed in-place edit approval"
      subtitle={request.askDecision?.message ?? 'Approve sed in-place file edit'}
      color="permission"
      width={width}
      overlayId={`perm-${request.id}`}
      onCycleMode={allowSessionEdits}
      onCancel={() =>
        onResolve({
          behavior: 'deny',
          message: 'User rejected sed in-place edit.',
        })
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
          <ThemedText bold>{command || '(empty sed command)'}</ThemedText>
          <ThemedText dimColor>
            Target files:{' '}
            {parsed.files.length > 0 ? parsed.files.join(', ') : '(none)'}
          </ThemedText>
          <ThemedText dimColor>
            Expressions:{' '}
            {parsed.scripts.length > 0 ? parsed.scripts.join(' ; ') : '(none)'}
          </ThemedText>
          {parsed.hasDangerousFlag && parsed.dangerousReason ? (
            <ThemedText color="warning">
              Warning: {parsed.dangerousReason}
            </ThemedText>
          ) : null}
        </ThemedBox>

        {previews.map(preview => (
          <Box key={preview.rawPath} flexDirection="column">
            <ThemedText bold>{preview.rawPath}</ThemedText>
            {preview.oldContent !== null &&
            preview.newContent !== null &&
            preview.oldContent !== preview.newContent ? (
              <FileEditToolDiff
                filePath={preview.rawPath}
                oldString={preview.oldContent}
                newString={preview.newContent}
                width={width - 4}
              />
            ) : (
              <ThemedText dimColor>
                {preview.note ?? '(No diff preview available)'}
              </ThemedText>
            )}
          </Box>
        ))}

        <ThemedText>Do you want to apply this sed edit?</ThemedText>
        <Select
          options={[
            { label: 'Yes, approve sed edit', value: 'once' },
            {
              label: `Yes, always allow ${ruleLabel}`,
              value: 'always_local',
              description: 'Save to .copilot/settings.local.json',
            },
            { label: 'No, reject sed edit', value: 'deny' },
            {
              type: 'input',
              label: 'Tell Copilot what to do differently…',
              placeholder: 'Tell Copilot what to do differently…',
              value: 'deny_feedback',
              inputValue: feedback,
              onInputChange: setFeedback,
              onInputSubmit: text => {
                const clean = text.trim()
                onResolve({
                  behavior: 'deny',
                  message: clean
                    ? `User rejected sed in-place edit: ${clean}`
                    : 'User rejected sed in-place edit.',
                })
              },
            },
          ]}
          onChange={choice => {
            if (choice === 'once') {
              onResolve({ behavior: 'allow' })
            } else if (choice === 'always_local') {
              onResolve({
                behavior: 'allow',
                updatedPermissions: buildAlwaysAllowUpdate(
                  toolName,
                  request.input,
                  'localSettings',
                  request.askDecision?.suggestions,
                ),
                persistToDisk: true,
              })
            } else {
              onResolve({
                behavior: 'deny',
                message: 'User rejected sed in-place edit.',
              })
            }
          }}
        />
      </Box>
    </PermissionDialog>
  )
}
