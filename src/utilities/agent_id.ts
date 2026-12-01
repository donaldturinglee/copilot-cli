/**
 * Deterministic and random Agent ID utilities for subagents and swarm teammates.
 */

import { asAgentId, type AgentId, toAgentId } from '../types/ids.js'
import { createAgentId } from './uuid.js'

export { asAgentId, createAgentId, toAgentId, type AgentId }

/**
 * Formats a deterministic teammate agent ID in the format `agentName@teamName`.
 */
export function formatAgentId(agentName: string, teamName: string): string {
  return `${agentName}@${teamName}`
}

/**
 * Sanitizes an agent name by stripping `@` separators and trimming whitespace.
 */
export function sanitizeAgentName(rawName: string): string {
  return rawName.replace(/@/g, '').trim()
}

/**
 * Parses a deterministic teammate agent ID (`agentName@teamName`) into its components.
 * Returns `null` if the ID does not contain an `@` separator.
 */
export function parseAgentId(
  agentId: string,
): { agentName: string; teamName: string } | null {
  const atIndex = agentId.indexOf('@')
  if (atIndex === -1) {
    return null
  }
  const agentName = agentId.slice(0, atIndex)
  const teamName = agentId.slice(atIndex + 1)
  if (!agentName || !teamName) {
    return null
  }
  return { agentName, teamName }
}

/**
 * Parses a subagent ID (`a<16hex>` or `a<label>-<16hex>`) created by `createAgentId()`.
 * Returns `null` if the ID does not match the subagent ID format.
 */
export function parseSubagentId(
  agentId: string,
): { label?: string; hex: string } | null {
  const match = /^a(?:(.+)-)?([0-9a-f]{16})$/.exec(agentId)
  if (!match) {
    return null
  }
  return {
    ...(match[1] ? { label: match[1] } : {}),
    hex: match[2]!,
  }
}

/**
 * Formats a request ID in the format `{requestType}-{timestamp}@{agentId}`.
 */
export function generateRequestId(
  requestType: string,
  agentId: string,
): string {
  const timestamp = Date.now()
  return `${requestType}-${timestamp}@${agentId}`
}

/**
 * Parses a request ID (`{requestType}-{timestamp}@{agentId}`) into its components.
 * Returns `null` if the request ID does not match the expected format.
 */
export function parseRequestId(
  requestId: string,
): { requestType: string; timestamp: number; agentId: string } | null {
  const atIndex = requestId.indexOf('@')
  if (atIndex === -1) {
    return null
  }

  const prefix = requestId.slice(0, atIndex)
  const agentId = requestId.slice(atIndex + 1)
  if (!agentId) {
    return null
  }

  const lastDashIndex = prefix.lastIndexOf('-')
  if (lastDashIndex === -1) {
    return null
  }

  const requestType = prefix.slice(0, lastDashIndex)
  const timestampStr = prefix.slice(lastDashIndex + 1)
  const timestamp = Number.parseInt(timestampStr, 10)

  if (!requestType || Number.isNaN(timestamp)) {
    return null
  }

  return { requestType, timestamp, agentId }
}
