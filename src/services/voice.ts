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

export function createSilencePcm16Frame(durationMs: number, sampleRate = 16_000): Buffer {
  const samples = Math.max(1, Math.round((sampleRate * durationMs) / 1000))
  return Buffer.alloc(samples * 2)
}
