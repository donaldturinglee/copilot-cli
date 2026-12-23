import {
  type AudioCaptureHandle,
  startLinear16AudioCapture,
} from '../../native/audio_capture/index.js'
import {
  connectVoiceStream,
  type VoiceStreamConnection,
} from './voice_stream_stt.js'

export const DEFAULT_VAD_RMS_THRESHOLD = 0.02

export function computeLinear16RmsLevel(pcm16Buffer: Buffer): number {
  const sampleCount = Math.floor(pcm16Buffer.byteLength / 2)
  if (sampleCount === 0) return 0
  let sumSquares = 0
  for (let i = 0; i < sampleCount; i++) {
    const sample = pcm16Buffer.readInt16LE(i * 2) / 32768
    sumSquares += sample * sample
  }
  return Math.min(1, Math.sqrt(sumSquares / sampleCount))
}

export function createSilencePcm16Frame(
  durationMs: number,
  sampleRate = 16_000,
): Buffer {
  const samples = Math.max(1, Math.round((sampleRate * durationMs) / 1000))
  return Buffer.alloc(samples * 2)
}

export function detectVoiceActivity(
  pcm16Buffer: Buffer,
  threshold: number = DEFAULT_VAD_RMS_THRESHOLD,
): boolean {
  if (pcm16Buffer.byteLength < 2) return false
  return computeLinear16RmsLevel(pcm16Buffer) >= threshold
}

export function normalizePcm16Gain(pcm16Buffer: Buffer, gain: number): Buffer {
  const sampleCount = Math.floor(pcm16Buffer.byteLength / 2)
  const out = Buffer.alloc(sampleCount * 2)
  if (sampleCount === 0) return out
  const safeGain = Number.isFinite(gain) ? Math.max(0, gain) : 1
  for (let i = 0; i < sampleCount; i++) {
    const raw = pcm16Buffer.readInt16LE(i * 2)
    const scaled = Math.round(raw * safeGain)
    const clamped = Math.max(-32768, Math.min(32767, scaled))
    out.writeInt16LE(clamped, i * 2)
  }
  return out
}

export type VoiceRecordingSnapshot = {
  isRecording: boolean
  currentRmsLevel: number
  peakRmsLevel: number
  durationMs: number
  bufferedAudioBytes: number
  hasVoiceActivity: boolean
  partialTranscript: string
  finalTranscript: string
  transcript: string
  error: string | null
}

export type VoiceRecordingControllerOptions = {
  wsUrlOverride?: string
  accessTokenOverride?: string
  language?: string
  keyterms?: readonly string[]
  vadThreshold?: number
  gain?: number
  enableSystemCapture?: boolean
  device?: string
  noDataTimeoutMs?: number
  safetyTimeoutMs?: number
  onRmsLevel?: (currentRms: number, peakRms: number) => void
  onTranscriptUpdate?: (
    liveTranscript: string,
    isFinal: boolean,
    snapshot: VoiceRecordingSnapshot,
  ) => void
  onError?: (error: string) => void
}

export class VoiceRecordingController {
  private readonly options: VoiceRecordingControllerOptions
  private captureHandle: AudioCaptureHandle | null = null
  private streamConn: VoiceStreamConnection | null = null
  private recording = false
  private startedAtMs: number | null = null
  private stoppedDurationMs = 0
  private currentRms = 0
  private peakRms = 0
  private audioBytes = 0
  private voiceDetected = false
  private partialText = ''
  private finalText = ''
  private lastError: string | null = null

  constructor(options?: VoiceRecordingControllerOptions) {
    this.options = options ?? {}
  }

  get isRecording(): boolean {
    return this.recording
  }

  get peakRmsLevel(): number {
    return this.peakRms
  }

  get currentRmsLevel(): number {
    return this.currentRms
  }

  get bufferedAudioBytes(): number {
    return this.audioBytes
  }

  get durationMs(): number {
    if (this.recording && this.startedAtMs !== null) {
      return Math.max(0, Date.now() - this.startedAtMs)
    }
    return this.stoppedDurationMs
  }

  get liveTranscript(): string {
    return `${this.finalText}${this.partialText}`
  }

  getSnapshot(): VoiceRecordingSnapshot {
    return {
      isRecording: this.recording,
      currentRmsLevel: this.currentRms,
      peakRmsLevel: this.peakRms,
      durationMs: this.durationMs,
      bufferedAudioBytes: this.audioBytes,
      hasVoiceActivity: this.voiceDetected,
      partialTranscript: this.partialText,
      finalTranscript: this.finalText,
      transcript: this.liveTranscript,
      error: this.lastError,
    }
  }

  async start(): Promise<boolean> {
    if (this.recording) {
      return true
    }

    this.currentRms = 0
    this.peakRms = 0
    this.audioBytes = 0
    this.voiceDetected = false
    this.partialText = ''
    this.finalText = ''
    this.lastError = null
    this.stoppedDurationMs = 0

    const conn = await connectVoiceStream(
      {
        onTranscript: (text, isFinal) => {
          if (text) {
            this.partialText += text
          }
          if (isFinal && this.partialText) {
            this.finalText += this.partialText
            this.partialText = ''
          }
          this.options.onTranscriptUpdate?.(
            this.liveTranscript,
            isFinal,
            this.getSnapshot(),
          )
        },
        onError: msg => {
          this.lastError = msg
          this.options.onError?.(msg)
        },
        onClose: () => {
          // Stream socket closed
        },
      },
      {
        wsUrlOverride: this.options.wsUrlOverride,
        accessTokenOverride: this.options.accessTokenOverride,
        language: this.options.language,
        keyterms: this.options.keyterms,
        noDataTimeoutMs: this.options.noDataTimeoutMs,
        safetyTimeoutMs: this.options.safetyTimeoutMs,
      },
    )

    if (!conn) {
      if (!this.lastError) {
        this.lastError = 'Unable to connect to voice transcription stream.'
        this.options.onError?.(this.lastError)
      }
      return false
    }

    this.streamConn = conn
    this.startedAtMs = Date.now()
    this.recording = true

    const gain = this.options.gain ?? 1
    const vadThreshold =
      this.options.vadThreshold ?? DEFAULT_VAD_RMS_THRESHOLD

    this.captureHandle = startLinear16AudioCapture(
      chunk => {
        if (!this.recording) return
        const processed =
          gain !== 1 ? normalizePcm16Gain(chunk, gain) : chunk
        const rms = computeLinear16RmsLevel(processed)
        this.currentRms = rms
        if (rms > this.peakRms) {
          this.peakRms = rms
        }
        if (rms >= vadThreshold) {
          this.voiceDetected = true
        }
        this.audioBytes += processed.byteLength
        this.options.onRmsLevel?.(this.currentRms, this.peakRms)
        this.streamConn?.send(processed)
      },
      {
        enableSystemCapture: this.options.enableSystemCapture ?? true,
        device: this.options.device,
      },
    )

    return true
  }

  async stop(): Promise<VoiceRecordingSnapshot> {
    if (this.startedAtMs !== null) {
      this.stoppedDurationMs = Math.max(0, Date.now() - this.startedAtMs)
      this.startedAtMs = null
    }
    this.recording = false
    this.currentRms = 0

    const capture = this.captureHandle
    this.captureHandle = null
    if (capture) {
      await capture.stop()
    }

    const conn = this.streamConn
    this.streamConn = null
    if (conn) {
      await conn.finalize()
      conn.close()
    }

    if (this.partialText) {
      this.finalText += this.partialText
      this.partialText = ''
    }

    return this.getSnapshot()
  }

  async cancel(): Promise<void> {
    if (this.startedAtMs !== null) {
      this.stoppedDurationMs = Math.max(0, Date.now() - this.startedAtMs)
      this.startedAtMs = null
    }
    this.recording = false
    this.currentRms = 0
    this.partialText = ''
    this.finalText = ''

    const capture = this.captureHandle
    this.captureHandle = null
    if (capture) {
      await capture.stop()
    }

    const conn = this.streamConn
    this.streamConn = null
    if (conn) {
      conn.close()
    }
  }
}
