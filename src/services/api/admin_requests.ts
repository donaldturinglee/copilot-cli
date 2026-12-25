import type { AxiosInstance } from 'axios'

export type AdminAccessRequest = {
  feature: string
  reason?: string
}

export async function submitAdminAccessRequest(
  _req: AdminAccessRequest,
  _options?: { baseUrl?: string; httpClient?: AxiosInstance },
): Promise<{ success: boolean; requestId?: string; error?: string }> {
  return {
    success: false,
    error: 'First-party admin requests are disabled in vendor-neutral Copilot CLI.',
  }
}
