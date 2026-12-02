import type { Readable, Writable } from 'stream'
import { encodeNativeMessage, NativeMessageDecoder } from './framing.js'

export type NativeHostBridgeOptions = {
  input: Readable
  output: Writable
  onMessage: (msg: unknown) => Promise<unknown | void> | unknown | void
}

export function startChromeNativeMessagingLoop(
  options: NativeHostBridgeOptions,
): { stop: () => void } {
  const decoder = new NativeMessageDecoder()

  const onData = (chunk: Buffer | string): void => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    const frames = decoder.push(buf)
    for (const msg of frames) {
      void Promise.resolve(options.onMessage(msg)).then(reply => {
        if (reply !== undefined) {
          options.output.write(encodeNativeMessage(reply))
        }
      })
    }
  }

  options.input.on('data', onData)
  return {
    stop() {
      options.input.off('data', onData)
    },
  }
}
