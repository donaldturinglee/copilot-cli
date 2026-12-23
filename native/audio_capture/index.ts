import { type ChildProcess, spawn } from 'child_process'

export type AudioCaptureBackend = 'ffmpeg' | 'sox' | 'none'

export type AudioCaptureHandle = {
  stop: () => Promise<void>
  sampleRate: number
  channels: number
}

export type AudioChunkCallback = (pcm16Chunk: Buffer) => void

export type AudioCaptureOptions = {
  enableSystemCapture?: boolean
  device?: string
  platformOverride?: NodeJS.Platform
}

let mockAudioCaptureFactory:
  | ((onChunk: AudioChunkCallback) => AudioCaptureHandle)
  | null = null

export function setAudioCaptureFactoryForTesting(
  factory: ((onChunk: AudioChunkCallback) => AudioCaptureHandle) | null,
): void {
  mockAudioCaptureFactory = factory
}

function probeBinary(
  binary: string,
  args: readonly string[],
  timeoutMs = 1_500,
): Promise<boolean> {
  return new Promise<boolean>(resolve => {
    let settled = false
    let child: ChildProcess
    try {
      child = spawn(binary, [...args], {
        stdio: 'ignore',
        windowsHide: true,
      })
    } catch {
      resolve(false)
      return
    }

    const finish = (ok: boolean) => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        resolve(ok)
      }
    }

    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        // Ignore
      }
      finish(false)
    }, timeoutMs)

    child.on('error', () => finish(false))
    child.on('close', code => finish(code === 0))
  })
}

export async function detectAudioCaptureBackend(
  probeOverride?: (
    binary: string,
    args: readonly string[],
  ) => Promise<boolean>,
): Promise<AudioCaptureBackend> {
  const probe = probeOverride ?? ((bin, args) => probeBinary(bin, args))
  if (await probe('ffmpeg', ['-version'])) {
    return 'ffmpeg'
  }
  if (await probe('sox', ['--version'])) {
    return 'sox'
  }
  return 'none'
}

function isVoiceLiveCaptureEnvEnabled(): boolean {
  return (
    process.env.VOICE_MODE === '1' ||
    process.env.VOICE_MODE === 'true' ||
    process.env.COPILOT_CLI_VOICE_MODE === '1'
  )
}

function buildSystemCaptureCommand(
  backend: 'ffmpeg' | 'sox',
  platform: NodeJS.Platform,
  device?: string,
): { binary: string; args: string[] } {
  if (backend === 'ffmpeg') {
    if (platform === 'win32') {
      return {
        binary: 'ffmpeg',
        args: [
          '-nostdin',
          '-loglevel',
          'error',
          '-f',
          'dshow',
          '-i',
          `audio=${device ?? 'default'}`,
          '-ar',
          '16000',
          '-ac',
          '1',
          '-f',
          's16le',
          '-',
        ],
      }
    }
    if (platform === 'darwin') {
      return {
        binary: 'ffmpeg',
        args: [
          '-nostdin',
          '-loglevel',
          'error',
          '-f',
          'avfoundation',
          '-i',
          `:${device ?? '0'}`,
          '-ar',
          '16000',
          '-ac',
          '1',
          '-f',
          's16le',
          '-',
        ],
      }
    }
    const linuxFormat = process.env.PULSE_SERVER ? 'pulse' : 'alsa'
    return {
      binary: 'ffmpeg',
      args: [
        '-nostdin',
        '-loglevel',
        'error',
        '-f',
        linuxFormat,
        '-i',
        device ?? 'default',
        '-ar',
        '16000',
        '-ac',
        '1',
        '-f',
        's16le',
        '-',
      ],
    }
  }

  // Sox raw 16kHz 1ch signed 16-bit LE PCM to stdout
  const soxArgs = device
    ? [
        '-q',
        '-t',
        platform === 'win32' ? 'waveaudio' : 'alsa',
        device,
        '-r',
        '16000',
        '-c',
        '1',
        '-b',
        '16',
        '-e',
        'signed-integer',
        '-L',
        '-t',
        'raw',
        '-',
      ]
    : [
        '-q',
        '-d',
        '-r',
        '16000',
        '-c',
        '1',
        '-b',
        '16',
        '-e',
        'signed-integer',
        '-L',
        '-t',
        'raw',
        '-',
      ]
  return { binary: 'sox', args: soxArgs }
}

export function startLinear16AudioCapture(
  onChunk: AudioChunkCallback,
  opts?: AudioCaptureOptions,
): AudioCaptureHandle {
  if (mockAudioCaptureFactory) {
    return mockAudioCaptureFactory(onChunk)
  }

  let stopped = false
  let child: ChildProcess | null = null

  const shouldAttemptSystemCapture = Boolean(
    opts?.enableSystemCapture || isVoiceLiveCaptureEnvEnabled(),
  )

  if (shouldAttemptSystemCapture) {
    const platform = opts?.platformOverride ?? process.platform
    void (async () => {
      try {
        const backend = await detectAudioCaptureBackend()
        if (stopped || backend === 'none') {
          return
        }
        const { binary, args } = buildSystemCaptureCommand(
          backend,
          platform,
          opts?.device,
        )
        const proc = spawn(binary, args, {
          stdio: ['ignore', 'pipe', 'ignore'],
          windowsHide: true,
        })
        proc.on('error', () => {
          // Graceful no-throw fallback when audio input device or binary fails
        })
        if (stopped) {
          try {
            proc.kill()
          } catch {
            // Ignore
          }
          return
        }
        child = proc
        proc.stdout?.on('data', (chunk: Buffer) => {
          if (!stopped && chunk.byteLength > 0) {
            onChunk(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
          }
        })
      } catch {
        // Graceful fallback when no system audio recorder is installed
      }
    })()
  }

  return {
    sampleRate: 16_000,
    channels: 1,
    async stop() {
      stopped = true
      const proc = child
      child = null
      if (!proc) return

      if (proc.exitCode === null && !proc.killed) {
        await new Promise<void>(resolve => {
          let done = false
          const finish = () => {
            if (!done) {
              done = true
              clearTimeout(killTimer)
              resolve()
            }
          }
          const killTimer = setTimeout(() => {
            try {
              proc.kill('SIGKILL')
            } catch {
              // Ignore
            }
            finish()
          }, 300)

          proc.once('close', finish)
          proc.once('error', finish)
          try {
            proc.kill('SIGTERM')
          } catch {
            finish()
          }
        })
      }
    },
  }
}
