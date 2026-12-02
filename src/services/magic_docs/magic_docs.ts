import { readFile, writeFile } from 'fs/promises'
import { buildMagicDocsUpdatePrompt } from './prompts.js'

const MAGIC_DOC_HEADER_PATTERN = /^#\s*MAGIC\s+DOC:\s*(.+)$/im
const ITALICS_PATTERN = /^[_*](.+?)[_*]\s*$/m

export type MagicDocHeader = {
  title: string
  instructions?: string
}

const trackedMagicDocs = new Map<string, MagicDocHeader>()

export function detectMagicDocHeader(content: string): MagicDocHeader | null {
  const firstChunk = content.slice(0, 2048)
  const match = firstChunk.match(MAGIC_DOC_HEADER_PATTERN)
  if (!match?.[1]) return null

  const title = match[1].trim()
  const after = firstChunk.slice((match.index ?? 0) + match[0].length)
  const nextLineMatch = after.match(/^\s*\r?\n(?:\s*\r?\n)?(.+?)(?:\r?\n|$)/)
  if (nextLineMatch?.[1]) {
    const italics = nextLineMatch[1].match(ITALICS_PATTERN)
    if (italics?.[1]) {
      return { title, instructions: italics[1].trim() }
    }
  }
  return { title }
}

export function inspectAndTrackMagicDoc(
  filePath: string,
  content: string,
): MagicDocHeader | null {
  const header = detectMagicDocHeader(content)
  if (header) {
    trackedMagicDocs.set(filePath, header)
  }
  return header
}

export function getTrackedMagicDocs(): ReadonlyMap<string, MagicDocHeader> {
  return trackedMagicDocs
}

export function clearTrackedMagicDocs(): void {
  trackedMagicDocs.clear()
}

export async function runMagicDocsMaintenance(
  updater: (args: {
    filePath: string
    prompt: string
    currentContent: string
  }) => Promise<string | null>,
): Promise<string[]> {
  const updatedPaths: string[] = []
  for (const [filePath] of trackedMagicDocs) {
    let currentContent: string
    try {
      currentContent = await readFile(filePath, 'utf8')
    } catch {
      trackedMagicDocs.delete(filePath)
      continue
    }
    const header = detectMagicDocHeader(currentContent)
    if (!header) {
      trackedMagicDocs.delete(filePath)
      continue
    }
    const prompt = buildMagicDocsUpdatePrompt({
      title: header.title,
      instructions: header.instructions,
      filePath,
    })
    const nextContent = await updater({ filePath, prompt, currentContent })
    if (
      nextContent &&
      nextContent !== currentContent &&
      detectMagicDocHeader(nextContent)
    ) {
      await writeFile(filePath, nextContent, 'utf8')
      updatedPaths.push(filePath)
    }
  }
  return updatedPaths
}
