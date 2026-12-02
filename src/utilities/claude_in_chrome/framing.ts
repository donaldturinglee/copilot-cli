import { jsonParse, jsonStringify } from '../slow_operations.js'

/**
 * Chrome Native Messaging specifies 4-byte little-endian uint32 message length
 * prefix followed by UTF-8 JSON bytes. Outbound messages from native host to
 * browser are capped at 1 MiB by Chrome.
 */
export const MAX_OUTBOUND_NATIVE_MESSAGE_BYTES = 1024 * 1024
export const MAX_INBOUND_NATIVE_MESSAGE_BYTES = 64 * 1024 * 1024

export function encodeNativeMessage(payload: unknown): Buffer {
  const jsonBytes = Buffer.from(jsonStringify(payload), 'utf8')
  if (jsonBytes.byteLength > MAX_OUTBOUND_NATIVE_MESSAGE_BYTES) {
    throw new Error(
      `Native message (${jsonBytes.byteLength} bytes) exceeds 1 MiB Chrome limit`,
    )
  }
  const frame = Buffer.allocUnsafe(4 + jsonBytes.byteLength)
  frame.writeUInt32LE(jsonBytes.byteLength, 0)
  jsonBytes.copy(frame, 4)
  return frame
}

/**
 * Streaming decoder for 4-byte little-endian Chrome Native Messaging frames.
 * Handles arbitrary chunk boundaries and coalesced multi-frame buffers.
 */
export class NativeMessageDecoder {
  private buffer: Buffer = Buffer.alloc(0)

  push(chunk: Buffer): unknown[] {
    this.buffer =
      this.buffer.byteLength === 0
        ? chunk
        : Buffer.concat([this.buffer, chunk])

    const decoded: unknown[] = []
    while (this.buffer.byteLength >= 4) {
      const bodyLength = this.buffer.readUInt32LE(0)
      if (bodyLength > MAX_INBOUND_NATIVE_MESSAGE_BYTES) {
        this.buffer = Buffer.alloc(0)
        throw new Error(
          `Inbound native message length (${bodyLength}) exceeds ${MAX_INBOUND_NATIVE_MESSAGE_BYTES} byte cap`,
        )
      }
      if (this.buffer.byteLength < 4 + bodyLength) {
        break
      }
      const jsonSlice = this.buffer
        .subarray(4, 4 + bodyLength)
        .toString('utf8')
      this.buffer = this.buffer.subarray(4 + bodyLength)
      decoded.push(jsonParse(jsonSlice))
    }
    return decoded
  }

  get bufferedBytes(): number {
    return this.buffer.byteLength
  }
}
