export const DEFAULT_SPINNER_VERBS = [
  'Thinking',
  'Analyzing',
  'Reasoning',
  'Exploring',
  'Inspecting',
  'Synthesizing',
  'Crafting',
  'Compiling',
  'Evaluating',
  'Planning',
  'Investigating',
  'Architecting',
  'Computing',
  'Pondering',
  'Deliberating',
  'Deciphering',
  'Orchestrating',
  'Refining',
  'Assembling',
  'Mapping',
  'Verifying',
  'Calibrating',
  'Working',
] as const

export function getSpinnerVerbs(
  customConfig?:
    | readonly string[]
    | { mode?: 'replace' | 'append'; verbs?: readonly string[] },
): readonly string[] {
  if (Array.isArray(customConfig)) {
    return customConfig.length > 0 ? customConfig : DEFAULT_SPINNER_VERBS
  }
  if (
    customConfig &&
    typeof customConfig === 'object' &&
    'verbs' in customConfig &&
    Array.isArray(customConfig.verbs) &&
    customConfig.verbs.length > 0
  ) {
    return customConfig.mode === 'replace'
      ? customConfig.verbs
      : [...DEFAULT_SPINNER_VERBS, ...customConfig.verbs]
  }
  return DEFAULT_SPINNER_VERBS
}
