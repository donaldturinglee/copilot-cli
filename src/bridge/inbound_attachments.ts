import type {
  ContentBlockParam,
  ImageBlockParam,
} from '@anthropic-ai/sdk/resources/messages.mjs'

const ALLOWED_IMAGE_MEDIA_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
])

export type InboundBridgeAttachment = {
  type: 'image' | 'text'
  mediaType?: string
  data: string
  filename?: string
}

/**
 * Normalizes inbound image/file attachments sent from web/mobile Remote Control
 * clients into Anthropic API `ContentBlockParam` blocks.
 */
export function convertInboundAttachmentsToBlocks(
  attachments: readonly InboundBridgeAttachment[],
): ContentBlockParam[] {
  const blocks: ContentBlockParam[] = []
  for (const att of attachments) {
    if (
      att.type === 'image' &&
      att.mediaType &&
      ALLOWED_IMAGE_MEDIA_TYPES.has(att.mediaType)
    ) {
      const imgBlock: ImageBlockParam = {
        type: 'image',
        source: {
          type: 'base64',
          media_type: att.mediaType as
            | 'image/jpeg'
            | 'image/png'
            | 'image/gif'
            | 'image/webp',
          data: att.data,
        },
      }
      blocks.push(imgBlock)
    } else if (att.data) {
      const label = att.filename ? `[Attachment: ${att.filename}]\n` : ''
      blocks.push({
        type: 'text',
        text: `${label}${att.data}`,
      })
    }
  }
  return blocks
}
