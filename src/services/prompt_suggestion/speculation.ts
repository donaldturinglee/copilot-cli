import { randomUUID } from 'crypto'
import { copyFile, mkdir, readFile, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { dirname, isAbsolute, join, relative, resolve } from 'path'
import type { Message } from '../../types/message.js'

export const MAX_SPECULATION_TURNS = 20

export type OverlaySpeculationSession = {
  id: string
  predictedPrompt: string
  workspaceRoot: string
  overlayDir: string
  writtenRelativePaths: Set<string>
  messages: Message[]
  turnsExecuted: number
  abortController: AbortController
  status: 'active' | 'committed' | 'aborted'
}

function normalizeWorkspaceRelative(
  workspaceRoot: string,
  targetPath: string,
): string {
  const absRoot = resolve(workspaceRoot)
  const absTarget = isAbsolute(targetPath)
    ? resolve(targetPath)
    : resolve(absRoot, targetPath)
  const rel = relative(absRoot, absTarget)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(
      `Speculation overlay write outside workspace refused: ${targetPath}`,
    )
  }
  return rel
}

/**
 * Starts a Copy-on-Write file-overlay speculation session bounded to at most
 * `MAX_SPECULATION_TURNS` (20) turns. Writes stay isolated inside `overlayDir`
 * until the user accepts the predicted prompt (`acceptOverlaySpeculation`), or
 * are discarded cleanly on divergence (`abortOverlaySpeculation`).
 */
export async function startOverlaySpeculation(options: {
  predictedPrompt: string
  workspaceRoot: string
  overlayBaseDir?: string
}): Promise<OverlaySpeculationSession> {
  const id = `spec_${randomUUID().replace(/-/g, '').slice(0, 12)}`
  const overlayDir = join(
    options.overlayBaseDir ?? join(tmpdir(), 'copilot-speculation'),
    String(process.pid),
    id,
  )
  await mkdir(overlayDir, { recursive: true })

  return {
    id,
    predictedPrompt: options.predictedPrompt,
    workspaceRoot: resolve(options.workspaceRoot),
    overlayDir,
    writtenRelativePaths: new Set<string>(),
    messages: [],
    turnsExecuted: 0,
    abortController: new AbortController(),
    status: 'active',
  }
}

export async function stageOverlayWrite(
  session: OverlaySpeculationSession,
  targetPath: string,
  content: string | Buffer,
): Promise<string> {
  if (session.status !== 'active') {
    throw new Error(`Cannot write to ${session.status} speculation overlay`)
  }
  if (session.turnsExecuted >= MAX_SPECULATION_TURNS) {
    throw new Error(
      `Speculation turn cap (${MAX_SPECULATION_TURNS}) reached`,
    )
  }
  const rel = normalizeWorkspaceRelative(session.workspaceRoot, targetPath)
  const stagedPath = join(session.overlayDir, rel)
  await mkdir(dirname(stagedPath), { recursive: true })
  await writeFile(stagedPath, content)
  session.writtenRelativePaths.add(rel)
  return stagedPath
}

export async function recordSpeculationTurn(
  session: OverlaySpeculationSession,
  turnMessages: readonly Message[],
): Promise<boolean> {
  if (session.status !== 'active') return false
  if (session.turnsExecuted >= MAX_SPECULATION_TURNS) {
    return false
  }
  session.turnsExecuted += 1
  session.messages.push(...turnMessages)
  return session.turnsExecuted <= MAX_SPECULATION_TURNS
}

export async function readThroughOverlay(
  session: OverlaySpeculationSession,
  targetPath: string,
): Promise<string> {
  const rel = normalizeWorkspaceRelative(session.workspaceRoot, targetPath)
  if (session.writtenRelativePaths.has(rel)) {
    return readFile(join(session.overlayDir, rel), 'utf8')
  }
  return readFile(join(session.workspaceRoot, rel), 'utf8')
}

export async function acceptOverlaySpeculation(
  session: OverlaySpeculationSession,
  submittedPrompt: string,
): Promise<{ committed: boolean; committedFiles: string[] }> {
  if (
    session.status !== 'active' ||
    submittedPrompt.trim() !== session.predictedPrompt.trim()
  ) {
    await abortOverlaySpeculation(session)
    return { committed: false, committedFiles: [] }
  }

  const committedFiles: string[] = []
  try {
    for (const rel of session.writtenRelativePaths) {
      const src = join(session.overlayDir, rel)
      const dest = join(session.workspaceRoot, rel)
      await mkdir(dirname(dest), { recursive: true })
      await copyFile(src, dest)
      committedFiles.push(dest)
    }
    session.status = 'committed'
    return { committed: true, committedFiles }
  } finally {
    await rm(session.overlayDir, { recursive: true, force: true }).catch(() => {})
  }
}

export async function abortOverlaySpeculation(
  session: OverlaySpeculationSession,
): Promise<void> {
  if (session.status === 'aborted') return
  session.status = 'aborted'
  session.abortController.abort()
  session.writtenRelativePaths.clear()
  await rm(session.overlayDir, { recursive: true, force: true }).catch(() => {})
}
