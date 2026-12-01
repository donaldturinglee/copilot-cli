/**
 * Tool description and system prompt for `RemoteTriggerTool`.
 */

import { REMOTE_TRIGGER_TOOL_NAME } from './constants.js'

export { REMOTE_TRIGGER_TOOL_NAME }

export const REMOTE_TRIGGER_DESCRIPTION =
  'Manage scheduled remote Copilot CLI agents (triggers) via the CCR API. Auth is handled in-process — the token never reaches the shell.'

export const DESCRIPTION = REMOTE_TRIGGER_DESCRIPTION

export const REMOTE_TRIGGER_PROMPT = `Call the remote-trigger API (/v1/code/triggers). Use this instead of curl — the OAuth/API bearer token is added automatically in-process and never exposed to shell commands.

Actions:
- list: GET /v1/code/triggers
- get: GET /v1/code/triggers/{trigger_id}
- create: POST /v1/code/triggers (requires body)
- update: POST /v1/code/triggers/{trigger_id} (requires body, partial update)
- run: POST /v1/code/triggers/{trigger_id}/run

The response is the HTTP status and raw JSON from the API.`

export const PROMPT = REMOTE_TRIGGER_PROMPT
