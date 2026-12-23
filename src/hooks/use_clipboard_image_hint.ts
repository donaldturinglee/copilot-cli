import { useCallback, useEffect, useRef, useState } from 'react'
import {
  type ClipboardImagePayload,
  hasClipboardImage,
  readClipboardImagePng,
} from '../utilities/screenshot_clipboard.js'

export type UseClipboardImageHintOptions = {
  checkOnMount?: boolean
  hasImageRunner?: () => Promise<boolean>
  readImageRunner?: () => Promise<Buffer | null>
  onPasteImage?: (image: ClipboardImagePayload) => void
}

export type UseClipboardImageHintResult = {
  hasImage: boolean
  checkClipboard: () => Promise<boolean>
  pasteClipboardImage: () => Promise<ClipboardImagePayload | null>
}

export function useClipboardImageHint(
  options?: UseClipboardImageHintOptions,
): UseClipboardImageHintResult {
  const [hasImage, setHasImage] = useState(false)
  const optsRef = useRef(options)
  optsRef.current = options

  const checkClipboard = useCallback(async (): Promise<boolean> => {
    const present = await hasClipboardImage(optsRef.current?.hasImageRunner)
    setHasImage(present)
    return present
  }, [])

  const pasteClipboardImage =
    useCallback(async (): Promise<ClipboardImagePayload | null> => {
      const payload = await readClipboardImagePng(
        optsRef.current?.readImageRunner,
      )
      setHasImage(payload !== null)
      if (payload) {
        optsRef.current?.onPasteImage?.(payload)
      }
      return payload
    }, [])

  useEffect(() => {
    if (optsRef.current?.checkOnMount) {
      void checkClipboard()
    }
  }, [checkClipboard])

  return {
    hasImage,
    checkClipboard,
    pasteClipboardImage,
  }
}
