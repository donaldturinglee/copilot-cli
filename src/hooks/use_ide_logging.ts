import { logForDebugging } from '../utilities/debug.js'

export function useIdeLogging() {
  return {
    logIdeEvent: (msg: string) => logForDebugging(`[ide] ${msg}`),
  }
}
