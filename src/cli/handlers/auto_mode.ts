import { errorMessage } from '../../utilities/errors.js'
import {
  getMainLoopModel,
  parseUserSpecifiedModel,
} from '../../utilities/model/model.js'
import {
  type AutoModeRules,
  buildYoloClassifierSystemPrompt,
  getDefaultExternalAutoModeRules,
} from '../../utilities/permissions/yolo_classifier.js'
import { getAutoModeConfig } from '../../utilities/settings/settings.js'
import { sideQuery } from '../../utilities/side_query.js'
import { jsonStringify } from '../../utilities/slow_operations.js'

function writeRules(rules: AutoModeRules): void {
  process.stdout.write(jsonStringify(rules, null, 2) + '\n')
}

export function autoModeDefaultsHandler(): void {
  writeRules(getDefaultExternalAutoModeRules())
}

export function autoModeConfigHandler(): void {
  const config = getAutoModeConfig()
  const defaults = getDefaultExternalAutoModeRules()
  writeRules({
    allow: config?.allow?.length ? config.allow : defaults.allow,
    soft_deny: config?.soft_deny?.length
      ? config.soft_deny
      : defaults.soft_deny,
    environment: config?.environment?.length
      ? config.environment
      : defaults.environment,
  })
}

const CRITIQUE_SYSTEM_PROMPT =
  'You are an expert reviewer of auto mode classifier rules for Copilot CLI.\n' +
  'Evaluate each custom allow, soft_deny, and environment rule for clarity, completeness, conflicts, and actionability.\n' +
  'Be concise and constructive.'

export async function autoModeCritiqueHandler(options: {
  model?: string
}): Promise<void> {
  const config = getAutoModeConfig()
  const hasCustomRules =
    (config?.allow?.length ?? 0) > 0 ||
    (config?.soft_deny?.length ?? 0) > 0 ||
    (config?.environment?.length ?? 0) > 0

  if (!hasCustomRules) {
    process.stdout.write(
      'No custom auto mode rules found.\n\n' +
        'Add rules to your settings file under autoMode.{allow, soft_deny, environment}.\n' +
        'Run `copilot auto-mode defaults` to see the default rules for reference.\n',
    )
    return
  }

  const model = options.model
    ? parseUserSpecifiedModel(options.model)
    : getMainLoopModel()

  const defaults = getDefaultExternalAutoModeRules()
  const classifierPrompt = buildYoloClassifierSystemPrompt()

  const userRulesSummary =
    formatRulesForCritique('allow', config?.allow ?? [], defaults.allow) +
    formatRulesForCritique(
      'soft_deny',
      config?.soft_deny ?? [],
      defaults.soft_deny,
    ) +
    formatRulesForCritique(
      'environment',
      config?.environment ?? [],
      defaults.environment,
    )

  process.stdout.write('Analyzing your auto mode rules...\n\n')

  try {
    const response = await sideQuery({
      querySource: 'yolo_classifier',
      model,
      system: CRITIQUE_SYSTEM_PROMPT,
      skipSystemPromptPrefix: true,
      maxTokens: 4096,
      messages: [
        {
          role: 'user',
          content:
            'Here is the full classifier system prompt:\n\n' +
            '<classifier_system_prompt>\n' +
            classifierPrompt +
            '\n</classifier_system_prompt>\n\n' +
            "Here are the user's custom rules:\n\n" +
            userRulesSummary +
            '\nPlease critique these custom rules.',
        },
      ],
    })
    const textBlock = response.content.find(block => block.type === 'text')
    if (textBlock && textBlock.type === 'text') {
      process.stdout.write(textBlock.text + '\n')
    } else {
      process.stdout.write('No critique was generated. Please try again.\n')
    }
  } catch (error) {
    process.stderr.write(
      'Failed to analyze rules: ' + errorMessage(error) + '\n',
    )
    process.exitCode = 1
  }
}

function formatRulesForCritique(
  section: string,
  userRules: readonly string[],
  defaultRules: readonly string[],
): string {
  if (userRules.length === 0) return ''
  const customLines = userRules.map(r => '- ' + r).join('\n')
  const defaultLines = defaultRules.map(r => '- ' + r).join('\n')
  return (
    `## ${section} (custom rules replacing defaults)\n` +
    `Custom:\n${customLines}\n\nDefaults being replaced:\n${defaultLines}\n\n`
  )
}
