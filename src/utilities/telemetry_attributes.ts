import {
  getClientType,
  getSessionId,
  getSessionSource,
} from '../bootstrap/state.js'

export function getStandardTelemetryAttributes(): Record<
  string,
  string | number | boolean
> {
  const version =
    (globalThis as { MACRO?: { VERSION?: string } }).MACRO?.VERSION ?? '0.0.1'
  return {
    'service.name': 'copilot-cli',
    'service.version': version,
    'copilot_cli.session_id': getSessionId(),
    'copilot_cli.client_type': getClientType(),
    'copilot_cli.platform': process.platform,
    'host.arch': process.arch,
    ...(getSessionSource()
      ? { 'copilot_cli.session_source': getSessionSource()! }
      : {}),
  }
}
