/**
 * Color palette assignment and pane layout façade delegating to the detected
 * `PaneBackend` in `backends/registry.ts`.
 */

import type { AgentColorName } from '../../types/forward.js'
import { isInsideTmux as detectIsInsideTmux } from './backends/detection.js'
import { detectAndGetBackend } from './backends/registry.js'
import type { CreatePaneResult, PaneId } from './backends/types.js'
import { AGENT_COLORS } from './constants.js'

const assignedAgentColors = new Map<string, AgentColorName>()
let nextColorIndex = 0

export function assignTeammateColor(agentId: string): AgentColorName {
  const existing = assignedAgentColors.get(agentId)
  if (existing) {
    return existing
  }
  const color = AGENT_COLORS[nextColorIndex % AGENT_COLORS.length]!
  nextColorIndex += 1
  assignedAgentColors.set(agentId, color)
  return color
}

export function getTeammateColor(agentId: string): AgentColorName | undefined {
  return assignedAgentColors.get(agentId)
}

export function clearTeammateColors(): void {
  assignedAgentColors.clear()
  nextColorIndex = 0
}

export async function isInsideTmux(): Promise<boolean> {
  return detectIsInsideTmux()
}

export async function createTeammatePaneInSwarmView(
  name: string,
  color: AgentColorName,
): Promise<CreatePaneResult> {
  const { backend } = await detectAndGetBackend()
  return backend.createTeammatePaneInSwarmView(name, color)
}

export async function enablePaneBorderStatus(
  windowTarget?: string,
  useExternalSession?: boolean,
): Promise<void> {
  const { backend } = await detectAndGetBackend()
  await backend.enablePaneBorderStatus(windowTarget, useExternalSession)
}

export async function sendCommandToPane(
  paneId: PaneId,
  command: string,
  useExternalSession?: boolean,
): Promise<void> {
  const { backend } = await detectAndGetBackend()
  await backend.sendCommandToPane(paneId, command, useExternalSession)
}
