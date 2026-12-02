import { mkdir, writeFile } from 'fs/promises'
import { dirname } from 'path'
import type { ActiveTraceSpan } from './session_tracing.js'

export type PerfettoTraceEvent = {
  name: string
  cat: string
  ph: 'X' | 'B' | 'E' | 'i'
  ts: number
  dur?: number
  pid: number
  tid: number
  args?: Record<string, unknown>
}

export type PerfettoTraceDocument = {
  traceEvents: PerfettoTraceEvent[]
  displayTimeUnit: 'ms'
}

export function spansToPerfettoTrace(
  spans: readonly ActiveTraceSpan[],
  pid: number = process.pid,
): PerfettoTraceDocument {
  const traceEvents: PerfettoTraceEvent[] = spans.map(span => {
    const tsUs = Number(span.startTimeUnixNano / 1_000n)
    const endUs = span.endTimeUnixNano
      ? Number(span.endTimeUnixNano / 1_000n)
      : tsUs
    return {
      name: span.name,
      cat: 'copilot_cli',
      ph: 'X',
      ts: tsUs,
      dur: Math.max(0, endUs - tsUs),
      pid,
      tid: 1,
      args: {
        traceId: span.traceId,
        spanId: span.spanId,
        status: span.status,
        ...span.attributes,
      },
    }
  })

  return {
    traceEvents,
    displayTimeUnit: 'ms',
  }
}

export async function exportPerfettoTraceToFile(
  filePath: string,
  spans: readonly ActiveTraceSpan[],
): Promise<PerfettoTraceDocument> {
  const doc = spansToPerfettoTrace(spans)
  await mkdir(dirname(filePath), { recursive: true })
  await writeFile(filePath, JSON.stringify(doc, null, 2) + '\n', 'utf8')
  return doc
}
