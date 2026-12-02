export function formatIdeSelectionContextXml(selection: {
  filePath: string
  text: string
  startLine?: number
  endLine?: number
}): string {
  const range =
    selection.startLine !== undefined && selection.endLine !== undefined
      ? ` lines="${selection.startLine}-${selection.endLine}"`
      : ''
  return `<ide_selection file="${selection.filePath}"${range}>\n${selection.text}\n</ide_selection>`
}
