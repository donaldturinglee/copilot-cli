export const JETBRAINS_IDES = new Set([
  'pycharm',
  'intellij',
  'webstorm',
  'phpstorm',
  'rubymine',
  'clion',
  'goland',
  'rider',
  'datagrip',
  'dataspell',
  'fleet',
  'androidstudio',
])

export function isJetBrainsIde(ideName: string): boolean {
  return JETBRAINS_IDES.has(ideName.toLowerCase().replace(/\s+/g, ''))
}
