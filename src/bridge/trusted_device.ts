import { createHash, randomBytes } from 'crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'fs'
import { hostname } from 'os'
import { dirname, join } from 'path'
import { getClaudeConfigHomeDir } from '../utilities/env_utils.js'

export type TrustedDeviceIdentity = {
  deviceId: string
  deviceName: string
  deviceToken: string
  createdAt: string
}

function getTrustedDevicePath(): string {
  return join(getClaudeConfigHomeDir(), 'bridge', 'trusted_device.json')
}

export function getOrCreateTrustedDevice(): TrustedDeviceIdentity {
  const filePath = getTrustedDevicePath()
  try {
    const raw = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<TrustedDeviceIdentity>
    if (
      raw &&
      typeof raw.deviceId === 'string' &&
      typeof raw.deviceToken === 'string'
    ) {
      return {
        deviceId: raw.deviceId,
        deviceName: raw.deviceName ?? hostname(),
        deviceToken: raw.deviceToken,
        createdAt: raw.createdAt ?? new Date().toISOString(),
      }
    }
  } catch {
    // Generate fresh device identity below
  }

  const seed = randomBytes(32)
  const deviceId = `dev_${createHash('sha256').update(seed).digest('hex').slice(0, 24)}`
  const deviceToken = randomBytes(32).toString('base64url')
  const identity: TrustedDeviceIdentity = {
    deviceId,
    deviceName: hostname(),
    deviceToken,
    createdAt: new Date().toISOString(),
  }

  try {
    mkdirSync(dirname(filePath), { recursive: true })
    writeFileSync(filePath, JSON.stringify(identity, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    })
  } catch {
    // Ephemeral fallback when config directory is read-only
  }

  return identity
}

export function getTrustedDeviceHeaders(): Record<string, string> {
  const device = getOrCreateTrustedDevice()
  return {
    'X-Claude-Device-Id': device.deviceId,
    'X-Claude-Device-Name': device.deviceName,
  }
}
