/**
 * Vendor-neutral Copilot CLI bootstrap stub (first-party Anthropic cloud
 * bootstrap endpoint `/api/claude_cli/bootstrap` is permanently disabled).
 */

export interface BootstrapData {
  client_data?: Record<string, unknown> | null
  additional_model_options?: Array<{
    value: string
    label: string
    description?: string
  }>
}

export async function fetchBootstrapData(): Promise<BootstrapData | null> {
  return null
}
