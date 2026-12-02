export function buildMagicDocsUpdatePrompt(args: {
  title: string
  instructions?: string
  filePath: string
}): string {
  const custom = args.instructions
    ? `\nDocument-specific instructions: ${args.instructions}\n`
    : ''
  return (
    `Update the Magic Doc "${args.title}" at \`${args.filePath}\` with concrete, durable architectural facts learned in this conversation.` +
    custom +
    `\nPreserve the \`# MAGIC DOC: ${args.title}\` header on line 1.`
  )
}
