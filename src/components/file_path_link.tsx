import { relative, resolve } from 'path'
import React from 'react'
import { pathToFileURL } from 'url'
import { Link } from '../ink/components/link.js'
import { getCwd } from '../utilities/cwd.js'
import { ThemedText } from './design_system/themed_text.js'

export type FilePathLinkProps = {
  filePath: string
  line?: number
  label?: string
}

function getDisplayFilePath(filePath: string): string {
  try {
    const cwd = getCwd()
    const abs = resolve(cwd, filePath)
    const rel = relative(cwd, abs)
    if (rel && !rel.startsWith('..') && !rel.startsWith('/')) {
      return rel
    }
  } catch {
    // ignore path errors
  }
  return filePath
}

export function FilePathLink({
  filePath,
  line,
  label,
}: FilePathLinkProps): React.ReactNode {
  let baseHref: string
  try {
    baseHref = pathToFileURL(resolve(getCwd(), filePath)).href
  } catch {
    const normalized = filePath.replace(/\\/g, '/')
    baseHref = `file://${normalized.startsWith('/') ? '' : '/'}${normalized}`
  }
  const url = line ? `${baseHref}#L${line}` : baseHref
  const shortPath = getDisplayFilePath(filePath)
  const display = label ?? (line ? `${shortPath}:${line}` : shortPath)
  return (
    <Link url={url}>
      <ThemedText>{display}</ThemedText>
    </Link>
  )
}
