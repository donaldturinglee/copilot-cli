import axios, { type AxiosInstance } from 'axios'
import { getSessionId } from '../../bootstrap/state.js'
import { isSinkKilled } from './sink_killswitch.js'

export type DatadogLogPayload = {
  ddsource: 'copilot-cli'
  service: 'copilot-cli'
  message: string
  session_id: string
  attributes: Record<string, boolean | number | undefined>
  timestamp: number
}

let ddBuffer: DatadogLogPayload[] = []
let ddExporterOverride:
  | ((batch: DatadogLogPayload[]) => Promise<void> | void)
  | null = null

export function setDatadogExporterForTesting(
  fn: ((batch: DatadogLogPayload[]) => Promise<void> | void) | null,
): void {
  ddExporterOverride = fn
}

export async function trackDatadogEvent(
  eventName: string,
  metadata: Record<string, boolean | number | undefined>,
): Promise<void> {
  if (isSinkKilled('datadog')) return
  const entry: DatadogLogPayload = {
    ddsource: 'copilot-cli',
    service: 'copilot-cli',
    message: eventName,
    session_id: getSessionId(),
    attributes: { ...metadata },
    timestamp: Date.now(),
  }
  ddBuffer.push(entry)
  if (ddExporterOverride || ddBuffer.length >= 50) {
    await flushDatadogEvents()
  }
}

export async function flushDatadogEvents(options?: {
  endpoint?: string
  httpClient?: AxiosInstance
}): Promise<number> {
  if (ddBuffer.length === 0) return 0
  const batch = ddBuffer.splice(0)
  if (ddExporterOverride) {
    await ddExporterOverride(batch)
    return batch.length
  }
  const url =
    options?.endpoint ?? process.env.COPILOT_CLI_DATADOG_INTAKE_URL ?? ''
  if (!url) return 0
  try {
    await (options?.httpClient ?? axios).post(url, batch, {
      headers: { 'Content-Type': 'application/json' },
      timeout: 5_000,
      validateStatus: () => true,
    })
    return batch.length
  } catch {
    return 0
  }
}

export async function shutdownDatadog(): Promise<void> {
  await flushDatadogEvents()
}

export function _resetDatadogForTesting(): void {
  ddBuffer = []
  ddExporterOverride = null
}
