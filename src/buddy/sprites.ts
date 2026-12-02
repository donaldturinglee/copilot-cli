import type { CompanionBones } from './types.js'

export function renderCompanionAsciiSprite(bones: CompanionBones): string {
  const hatGlyph =
    bones.hat === 'crown'
      ? '♛'
      : bones.hat === 'tophat'
        ? '🎩'
        : bones.hat === 'wizard'
          ? '▲'
          : bones.hat === 'halo'
            ? '○'
            : ''
  const sparkle = bones.shiny ? '✨' : ''
  return `${hatGlyph}(${bones.eye}_${bones.eye})${sparkle}`
}
