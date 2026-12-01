/**
 * Disk-synced (`~/.copilot/teams/<team>/permissions/{pending,resolved}/`) and
 * mailbox-transported permission coordination between swarm workers and leader.
 */

import type { ContentBlockParam } from '@anthropic-ai/sdk/resources/messages.mjs'
import { mkdir, readdir, readFile, unlink, writeFile } from 'fs/promises'
import { join } from 'path'
import { z } from 'zod/v4'
import type { PermissionUpdate } from '../../types/permissions.js'
import { logForDebugging } from '../debug.js'
import { getErrnoCode } from '../errors.js'
import { lazySchema } from '../lazy_schema.js'
import * as lockfile from '../lockfile.js'
import { logError } from '../log.js'
import { permissionUpdateSchema } from '../permissions/permission_update_schema.js'
import { jsonParse, jsonStringify } from '../slow_operations.js'
import {
  getAgentId,
  getAgentName,
  getTeammateColor,
  getTeamName,
} from '../teammate.js'
import {
  createPermissionRequestMessage,
  createPermissionResponseMessage,
  createSandboxPermissionRequestMessage,
  createSandboxPermissionResponseMessage,
  writeToMailbox,
} from '../teammate_mailbox.js'
import { TEAM_LEAD_NAME } from './constants.js'
import { getTeamDir, readTeamFileAsync } from './team_helpers.js'

const LOCK_OPTIONS = {
  retries: {
    retries: 20,
    minTimeout: 5,
    maxTimeout: 100,
  },
}

export const SwarmPermissionRequestSchema = lazySchema(() =>
  z.object({
    id: z.string(),
    workerId: z.string(),
    workerName: z.string(),
    workerColor: z.string().optional(),
    teamName: z.string(),
    toolName: z.string(),
    toolUseId: z.string(),
    description: z.string(),
    input: z.record(z.string(), z.unknown()),
    permissionSuggestions: z.array(z.unknown()),
    status: z.enum(['pending', 'approved', 'rejected']),
    resolvedBy: z.enum(['worker', 'leader']).optional(),
    resolvedAt: z.number().optional(),
    feedback: z.string().optional(),
    updatedInput: z.record(z.string(), z.unknown()).optional(),
    permissionUpdates: z.array(z.unknown()).optional(),
    createdAt: z.number(),
  }),
)

export type SwarmPermissionRequest = z.infer<
  ReturnType<typeof SwarmPermissionRequestSchema>
>

export type PermissionResolution = {
  decision: 'approved' | 'rejected'
  resolvedBy: 'worker' | 'leader'
  feedback?: string
  updatedInput?: Record<string, unknown>
  permissionUpdates?: PermissionUpdate[]
}

export function getPermissionDir(teamName: string): string {
  return join(getTeamDir(teamName), 'permissions')
}

function getPendingDir(teamName: string): string {
  return join(getPermissionDir(teamName), 'pending')
}

function getResolvedDir(teamName: string): string {
  return join(getPermissionDir(teamName), 'resolved')
}

async function ensurePermissionDirsAsync(teamName: string): Promise<void> {
  const permDir = getPermissionDir(teamName)
  const pendingDir = getPendingDir(teamName)
  const resolvedDir = getResolvedDir(teamName)
  for (const dir of [permDir, pendingDir, resolvedDir]) {
    await mkdir(dir, { recursive: true })
  }
}

async function ensurePendingLockFile(teamName: string): Promise<string> {
  await ensurePermissionDirsAsync(teamName)
  const lockFilePath = join(getPendingDir(teamName), '.lock')
  try {
    await writeFile(lockFilePath, '', { encoding: 'utf-8', flag: 'wx' })
  } catch {
    // Already exists
  }
  return lockFilePath
}

function getPendingRequestPath(teamName: string, requestId: string): string {
  return join(getPendingDir(teamName), `${requestId}.json`)
}

function getResolvedRequestPath(teamName: string, requestId: string): string {
  return join(getResolvedDir(teamName), `${requestId}.json`)
}

export function generateRequestId(): string {
  return `perm-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`
}

export function createPermissionRequest(params: {
  id?: string
  toolName: string
  toolUseId: string
  input: Record<string, unknown>
  description: string
  permissionSuggestions?: unknown[]
  teamName?: string
  workerId?: string
  workerName?: string
  workerColor?: string
}): SwarmPermissionRequest {
  const teamName = params.teamName || getTeamName()
  const workerId = params.workerId || getAgentId()
  const workerName = params.workerName || getAgentName()
  const workerColor = params.workerColor || getTeammateColor()

  if (!teamName) {
    throw new Error('Team name is required for permission requests')
  }
  if (!workerId) {
    throw new Error('Worker ID is required for permission requests')
  }
  if (!workerName) {
    throw new Error('Worker name is required for permission requests')
  }

  return {
    id: params.id ?? generateRequestId(),
    workerId,
    workerName,
    workerColor,
    teamName,
    toolName: params.toolName,
    toolUseId: params.toolUseId,
    description: params.description,
    input: params.input,
    permissionSuggestions: params.permissionSuggestions ?? [],
    status: 'pending',
    createdAt: Date.now(),
  }
}

export async function writePermissionRequest(
  request: SwarmPermissionRequest,
): Promise<SwarmPermissionRequest> {
  const lockFilePath = await ensurePendingLockFile(request.teamName)
  const pendingPath = getPendingRequestPath(request.teamName, request.id)

  let release: (() => Promise<void>) | undefined
  try {
    release = await lockfile.lock(lockFilePath, LOCK_OPTIONS)
    await writeFile(pendingPath, jsonStringify(request, null, 2), 'utf-8')
    return request
  } catch (error) {
    logError(error)
    throw error
  } finally {
    if (release) {
      await release()
    }
  }
}

export const submitPermissionRequest = writePermissionRequest

export async function readPendingPermissions(
  teamName?: string,
): Promise<SwarmPermissionRequest[]> {
  const team = teamName || getTeamName()
  if (!team) {
    return []
  }

  const pendingDir = getPendingDir(team)
  let files: string[]
  try {
    files = await readdir(pendingDir)
  } catch (error) {
    if (getErrnoCode(error) === 'ENOENT') {
      return []
    }
    logError(error)
    return []
  }

  const jsonFiles = files.filter(f => f.endsWith('.json') && f !== '.lock')
  const results = await Promise.all(
    jsonFiles.map(async file => {
      try {
        const content = await readFile(join(pendingDir, file), 'utf-8')
        const parsed = SwarmPermissionRequestSchema().safeParse(
          jsonParse(content),
        )
        return parsed.success ? parsed.data : null
      } catch {
        return null
      }
    }),
  )

  const requests = results.filter(
    (item): item is SwarmPermissionRequest => item !== null,
  )
  requests.sort((a, b) => a.createdAt - b.createdAt)
  return requests
}

export async function readResolvedPermission(
  requestId: string,
  teamName?: string,
): Promise<SwarmPermissionRequest | null> {
  const team = teamName || getTeamName()
  if (!team) {
    return null
  }

  const resolvedPath = getResolvedRequestPath(team, requestId)
  try {
    const content = await readFile(resolvedPath, 'utf-8')
    const parsed = SwarmPermissionRequestSchema().safeParse(jsonParse(content))
    return parsed.success ? parsed.data : null
  } catch (error) {
    if (getErrnoCode(error) === 'ENOENT') {
      return null
    }
    logError(error)
    return null
  }
}

export async function resolvePermission(
  requestId: string,
  resolution: PermissionResolution,
  teamName?: string,
): Promise<boolean> {
  const team = teamName || getTeamName()
  if (!team) {
    return false
  }

  const lockFilePath = await ensurePendingLockFile(team)
  const pendingPath = getPendingRequestPath(team, requestId)
  const resolvedPath = getResolvedRequestPath(team, requestId)

  let release: (() => Promise<void>) | undefined
  try {
    release = await lockfile.lock(lockFilePath, LOCK_OPTIONS)
    let content: string
    try {
      content = await readFile(pendingPath, 'utf-8')
    } catch (error) {
      if (getErrnoCode(error) === 'ENOENT') {
        return false
      }
      throw error
    }

    const parsed = SwarmPermissionRequestSchema().safeParse(jsonParse(content))
    if (!parsed.success) {
      return false
    }

    const request = parsed.data
    const resolvedRequest: SwarmPermissionRequest = {
      ...request,
      status: resolution.decision === 'approved' ? 'approved' : 'rejected',
      resolvedBy: resolution.resolvedBy,
      resolvedAt: Date.now(),
      feedback: resolution.feedback,
      updatedInput: resolution.updatedInput,
      permissionUpdates: resolution.permissionUpdates,
    }

    await writeFile(
      resolvedPath,
      jsonStringify(resolvedRequest, null, 2),
      'utf-8',
    )
    await unlink(pendingPath)
    return true
  } catch (error) {
    logError(error)
    return false
  } finally {
    if (release) {
      await release()
    }
  }
}

export async function cleanupOldResolutions(
  teamName?: string,
  maxAgeMs = 3600000,
): Promise<number> {
  const team = teamName || getTeamName()
  if (!team) {
    return 0
  }

  const resolvedDir = getResolvedDir(team)
  let files: string[]
  try {
    files = await readdir(resolvedDir)
  } catch (error) {
    if (getErrnoCode(error) === 'ENOENT') {
      return 0
    }
    logError(error)
    return 0
  }

  const now = Date.now()
  const jsonFiles = files.filter(f => f.endsWith('.json'))
  const cleanupResults = await Promise.all(
    jsonFiles.map(async file => {
      const filePath = join(resolvedDir, file)
      try {
        const content = await readFile(filePath, 'utf-8')
        const request = jsonParse(content) as SwarmPermissionRequest
        const resolvedAt = request.resolvedAt || request.createdAt
        if (now - resolvedAt >= maxAgeMs) {
          await unlink(filePath)
          return 1
        }
        return 0
      } catch {
        try {
          await unlink(filePath)
          return 1
        } catch {
          return 0
        }
      }
    }),
  )

  return cleanupResults.reduce<number>((sum, n) => sum + n, 0)
}

export type PermissionResponse = {
  requestId: string
  decision: 'approved' | 'denied'
  timestamp: string
  feedback?: string
  updatedInput?: Record<string, unknown>
  permissionUpdates?: unknown[]
}

export async function pollForResponse(
  requestId: string,
  _agentName?: string,
  teamName?: string,
): Promise<PermissionResponse | null> {
  const resolved = await readResolvedPermission(requestId, teamName)
  if (!resolved) {
    return null
  }

  return {
    requestId: resolved.id,
    decision: resolved.status === 'approved' ? 'approved' : 'denied',
    timestamp: resolved.resolvedAt
      ? new Date(resolved.resolvedAt).toISOString()
      : new Date(resolved.createdAt).toISOString(),
    feedback: resolved.feedback,
    updatedInput: resolved.updatedInput,
    permissionUpdates: resolved.permissionUpdates,
  }
}

export async function deleteResolvedPermission(
  requestId: string,
  teamName?: string,
): Promise<boolean> {
  const team = teamName || getTeamName()
  if (!team) {
    return false
  }
  const resolvedPath = getResolvedRequestPath(team, requestId)
  try {
    await unlink(resolvedPath)
    return true
  } catch (error) {
    if (getErrnoCode(error) === 'ENOENT') {
      return false
    }
    logError(error)
    return false
  }
}

export async function removeWorkerResponse(
  requestId: string,
  _agentName?: string,
  teamName?: string,
): Promise<void> {
  await deleteResolvedPermission(requestId, teamName)
}

export function isTeamLeader(teamName?: string): boolean {
  const team = teamName || getTeamName()
  if (!team) {
    return false
  }
  const agentId = getAgentId()
  return !agentId || agentId === TEAM_LEAD_NAME || agentId.startsWith(`${TEAM_LEAD_NAME}@`)
}

export function isSwarmWorker(): boolean {
  const teamName = getTeamName()
  const agentId = getAgentId()
  return Boolean(teamName && agentId && !isTeamLeader(teamName))
}

export async function getLeaderName(teamName?: string): Promise<string | null> {
  const team = teamName || getTeamName()
  if (!team) {
    return null
  }
  const teamFile = await readTeamFileAsync(team)
  if (!teamFile) {
    return TEAM_LEAD_NAME
  }
  const leadMember = teamFile.members.find(
    m => m.agentId === teamFile.leadAgentId,
  )
  return leadMember?.name || TEAM_LEAD_NAME
}

export async function sendPermissionRequestViaMailbox(
  request: SwarmPermissionRequest,
): Promise<boolean> {
  const leaderName = await getLeaderName(request.teamName)
  if (!leaderName) {
    return false
  }

  try {
    const message = createPermissionRequestMessage({
      request_id: request.id,
      agent_id: request.workerName,
      tool_name: request.toolName,
      tool_use_id: request.toolUseId,
      description: request.description,
      input: request.input,
      permission_suggestions: request.permissionSuggestions,
    })

    await writeToMailbox(
      leaderName,
      {
        from: request.workerName,
        text: jsonStringify(message),
        timestamp: new Date().toISOString(),
        color: request.workerColor,
      },
      request.teamName,
    )
    return true
  } catch (error) {
    logError(error)
    return false
  }
}

export async function sendPermissionResponseViaMailbox(
  workerName: string,
  resolution: PermissionResolution,
  requestId: string,
  teamName?: string,
): Promise<boolean> {
  const team = teamName || getTeamName()
  if (!team) {
    return false
  }

  try {
    const message = createPermissionResponseMessage({
      request_id: requestId,
      subtype: resolution.decision === 'approved' ? 'success' : 'error',
      error: resolution.feedback,
      updated_input: resolution.updatedInput,
      permission_updates: resolution.permissionUpdates,
    })

    const senderName = getAgentName() || TEAM_LEAD_NAME
    await writeToMailbox(
      workerName,
      {
        from: senderName,
        text: jsonStringify(message),
        timestamp: new Date().toISOString(),
      },
      team,
    )
    return true
  } catch (error) {
    logError(error)
    return false
  }
}

export function generateSandboxRequestId(): string {
  return `sandbox-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`
}

export async function sendSandboxPermissionRequestViaMailbox(
  host: string,
  requestId: string,
  teamName?: string,
): Promise<boolean> {
  const team = teamName || getTeamName()
  if (!team) {
    return false
  }
  const leaderName = await getLeaderName(team)
  if (!leaderName) {
    return false
  }
  const workerId = getAgentId()
  const workerName = getAgentName()
  const workerColor = getTeammateColor()
  if (!workerId || !workerName) {
    return false
  }

  try {
    const message = createSandboxPermissionRequestMessage({
      requestId,
      workerId,
      workerName,
      workerColor,
      host,
    })

    await writeToMailbox(
      leaderName,
      {
        from: workerName,
        text: jsonStringify(message),
        timestamp: new Date().toISOString(),
        color: workerColor,
      },
      team,
    )
    return true
  } catch (error) {
    logError(error)
    return false
  }
}

export async function sendSandboxPermissionResponseViaMailbox(
  workerName: string,
  requestId: string,
  host: string,
  allow: boolean,
  teamName?: string,
): Promise<boolean> {
  const team = teamName || getTeamName()
  if (!team) {
    return false
  }

  try {
    const message = createSandboxPermissionResponseMessage({
      requestId,
      host,
      allow,
    })
    const senderName = getAgentName() || TEAM_LEAD_NAME
    await writeToMailbox(
      workerName,
      {
        from: senderName,
        text: jsonStringify(message),
        timestamp: new Date().toISOString(),
      },
      team,
    )
    return true
  } catch (error) {
    logError(error)
    return false
  }
}

// ============================================================================
// Worker Callback Registries (shared between in_process_runner & poller hooks)
// ============================================================================

export function parsePermissionUpdates(raw: unknown): PermissionUpdate[] {
  if (!Array.isArray(raw)) {
    return []
  }
  const schema = permissionUpdateSchema()
  const valid: PermissionUpdate[] = []
  for (const entry of raw) {
    const result = schema.safeParse(entry)
    if (result.success) {
      valid.push(result.data)
    } else {
      logForDebugging(
        `[PermissionSync] Dropping malformed permissionUpdate entry: ${result.error.message}`,
      )
    }
  }
  return valid
}

export type PermissionResponseCallback = {
  requestId: string
  toolUseId: string
  onAllow: (
    updatedInput: Record<string, unknown> | undefined,
    permissionUpdates: PermissionUpdate[],
    feedback?: string,
    contentBlocks?: ContentBlockParam[],
  ) => void
  onReject: (feedback?: string, contentBlocks?: ContentBlockParam[]) => void
}

const pendingCallbacks = new Map<string, PermissionResponseCallback>()

export function registerPermissionCallback(
  callback: PermissionResponseCallback,
): void {
  pendingCallbacks.set(callback.requestId, callback)
}

export function unregisterPermissionCallback(requestId: string): void {
  pendingCallbacks.delete(requestId)
}

export function hasPermissionCallback(requestId: string): boolean {
  return pendingCallbacks.has(requestId)
}

export function getPendingPermissionCallbackIds(): string[] {
  return [...pendingCallbacks.keys()]
}

export function processMailboxPermissionResponse(params: {
  requestId: string
  decision: 'approved' | 'rejected'
  feedback?: string
  updatedInput?: Record<string, unknown>
  permissionUpdates?: unknown
}): boolean {
  const callback = pendingCallbacks.get(params.requestId)
  if (!callback) {
    return false
  }
  pendingCallbacks.delete(params.requestId)
  if (params.decision === 'approved') {
    callback.onAllow(
      params.updatedInput,
      parsePermissionUpdates(params.permissionUpdates),
    )
  } else {
    callback.onReject(params.feedback)
  }
  return true
}

export type SandboxPermissionResponseCallback = {
  requestId: string
  host: string
  resolve: (allow: boolean) => void
}

const pendingSandboxCallbacks = new Map<
  string,
  SandboxPermissionResponseCallback
>()

export function registerSandboxPermissionCallback(
  callback: SandboxPermissionResponseCallback,
): void {
  pendingSandboxCallbacks.set(callback.requestId, callback)
}

export function unregisterSandboxPermissionCallback(requestId: string): void {
  pendingSandboxCallbacks.delete(requestId)
}

export function hasSandboxPermissionCallback(requestId: string): boolean {
  return pendingSandboxCallbacks.has(requestId)
}

export function processSandboxPermissionResponse(params: {
  requestId: string
  host: string
  allow: boolean
}): boolean {
  const callback = pendingSandboxCallbacks.get(params.requestId)
  if (!callback) {
    return false
  }
  pendingSandboxCallbacks.delete(params.requestId)
  callback.resolve(params.allow)
  return true
}

export function clearAllPendingCallbacks(): void {
  pendingCallbacks.clear()
  pendingSandboxCallbacks.clear()
}
