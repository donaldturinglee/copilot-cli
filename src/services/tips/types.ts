export type TipDefinition = {
  id: string
  text: string
  cooldownSessions?: number
  isRelevant?: () => boolean
}

export type TipHistoryMap = Record<string, number>
