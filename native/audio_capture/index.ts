export type AudioCaptureHandle = {
  stop: () => Promise<void>
  sampleRate: number
  channels: number
}

export type AudioChunkCallback = (pcm16Chunk: Buffer) => void

let mockAudioCaptureFactory:
  | ((onChunk: AudioChunkCallback) => AudioCaptureHandle)
  | null = null

export function setAudioCaptureFactoryForTesting(
  factory: ((onChunk: AudioChunkCallback) => AudioCaptureHandle) | null,
): void {
  mockAudioCaptureFactory = factory
}

export function startLinear16AudioCapture(
  onChunk: AudioChunkCallback,
): AudioCaptureHandle {
  if (mockAudioCaptureFactory) {
    return mockAudioCaptureFactory(onChunk)
  }
  let stopped = false
  return {
    sampleRate: 16_000,
    channels: 1,
    async stop() {
      stopped = true
      void stopped
    },
  }
}
