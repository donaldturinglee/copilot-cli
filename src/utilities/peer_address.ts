/**
 * Peer address parsing and deterministic `member@team` / request ID helpers.
 */

import { isValidTaskId } from '../task.js'
import { toAgentId } from '../types/ids.js'

export type LegacyParsedAddress =
  | { type: 'uds'; scheme: 'uds'; target: string }
  | { type: 'bridge'; scheme: 'bridge'; target: string }
  | {
      type: 'teammate'
      scheme: 'other'
      target: string
      memberName: string
      teamName?: string
    }
  | {
      type: 'agentId'
      scheme: 'other'
      target: string
      agentId: string
    }

/**
 * Parse a peer destination into a discriminated address (`uds`, `bridge`,
 * `teammate`, or `agentId`).
 */
export function parseAddress(to: string): LegacyParsedAddress {
  if (to.startsWith('uds:')) {
    return { type: 'uds', scheme: 'uds', target: to.slice(4) }
  }
  if (to.startsWith('bridge:')) {
    return { type: 'bridge', scheme: 'bridge', target: to.slice(7) }
  }
  if (to.startsWith('/')) {
    return { type: 'uds', scheme: 'uds', target: to }
  }
  const atIdx = to.indexOf('@')
  if (atIdx > 0 && atIdx < to.length - 1) {
    return {
      type: 'teammate',
      scheme: 'other',
      target: to,
      memberName: to.slice(0, atIdx),
      teamName: to.slice(atIdx + 1),
    }
  }
  if (toAgentId(to) !== null || isValidTaskId(to)) {
    return {
      type: 'agentId',
      scheme: 'other',
      target: to,
      agentId: to,
    }
  }
  return {
    type: 'teammate',
    scheme: 'other',
    target: to,
    memberName: to,
  }
}

export type ParsedPeerAddress =
  | { kind: 'broadcast' }
  | { kind: 'uds'; target: string }
  | { kind: 'bridge'; target: string }
  | {
      kind: 'teammate'
      agentName: string
      teamName?: string
      agentId?: string
    }
  | { kind: 'agent'; target: string }

/**
 * Parses a peer destination (`*`, `member@team`, `uds:...`, `bridge:...`,
 * background task/agent ID, or bare teammate name).
 */
export function parsePeerAddress(to: string): ParsedPeerAddress {
  const trimmed = to.trim()
  if (trimmed === '*') {
    return { kind: 'broadcast' }
  }
  const uriAddr = parseAddress(trimmed)
  if (uriAddr.scheme === 'uds') {
    return { kind: 'uds', target: uriAddr.target }
  }
  if (uriAddr.scheme === 'bridge') {
    return { kind: 'bridge', target: uriAddr.target }
  }
  const parsedMember = parseAgentId(trimmed)
  if (parsedMember) {
    return {
      kind: 'teammate',
      agentName: parsedMember.agentName,
      teamName: parsedMember.teamName,
      agentId: trimmed,
    }
  }
  if (toAgentId(trimmed) !== null || isValidTaskId(trimmed)) {
    return { kind: 'agent', target: trimmed }
  }
  return { kind: 'teammate', agentName: trimmed }
}

/**
 * Formats an agent ID as `agentName@teamName`.
 */
export function formatAgentId(agentName: string, teamName: string): string {
  return `${agentName}@${teamName}`
}

/**
 * Parses `agentName@teamName` into `{ agentName, teamName }`, or `null` if invalid.
 */
export function parseAgentId(
  agentId: string,
): { agentName: string; teamName: string } | null {
  const atIndex = agentId.indexOf('@')
  if (atIndex <= 0 || atIndex === agentId.length - 1) {
    return null
  }
  return {
    agentName: agentId.slice(0, atIndex),
    teamName: agentId.slice(atIndex + 1),
  }
}

/**
 * Formats a request ID as `{requestType}-{timestamp}@{agentId}`.
 */
export function generateRequestId(
  requestType: string,
  agentId: string,
): string {
  return `${requestType}-${Date.now()}@${agentId}`
}

/**
 * Parses a request ID produced by `generateRequestId`.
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
  const lastDashIndex = prefix.lastIndexOf('-')
  if (lastDashIndex === -1) {
    return null
  }
  const requestType = prefix.slice(0, lastDashIndex)
  const timestamp = Number.parseInt(prefix.slice(lastDashIndex + 1), 10)
  if (Number.isNaN(timestamp) || !requestType || !agentId) {
    return null
  }
  return { requestType, timestamp, agentId }
}
