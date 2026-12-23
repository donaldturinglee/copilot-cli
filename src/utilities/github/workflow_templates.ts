/**
 * GitHub Actions workflow templates for Anthropic and multi-vendor Copilot CLI setups.
 */

import {
  isAnthropicProvider,
  isLocalProvider,
  type ApiProvider,
} from '../model/providers.js'

/**
 * Legacy default Claude Code GitHub Actions workflow preserved for backwards compatibility.
 */
export const DEFAULT_GITHUB_ACTION_WORKFLOW = `name: Claude Code

on:
  issue_comment:
    types: [created]
  pull_request_review_comment:
    types: [created]
  issues:
    types: [opened, assigned]

jobs:
  claude:
    if: |
      (github.event_name == 'issue_comment' && contains(github.event.comment.body, '@claude')) ||
      (github.event_name == 'pull_request_review_comment' && contains(github.event.comment.body, '@claude')) ||
      (github.event_name == 'issues' && contains(github.event.issue.body, '@claude'))
    runs-on: ubuntu-latest
    permissions:
      contents: read
      pull-requests: read
      issues: read
      id-token: write
    steps:
      - name: Checkout repository
        uses: actions/checkout@v4
        with:
          fetch-depth: 1

      - name: Run Claude Code
        uses: anthropics/claude-code-action@beta
        with:
          anthropic_api_key: \${{ secrets.ANTHROPIC_API_KEY }}
`

/**
 * Parameters for building a multi-vendor GitHub Actions workflow.
 */
export interface MultiVendorCopilotWorkflowParams {
  provider: ApiProvider
  workflowType?: 'mention' | 'pr-review' | 'review' | 'full'
  secretName?: string
  model?: string
  runtime?: 'bun' | 'node'
  triggerHandle?: string
  branches?: readonly string[]
}

/**
 * Returns the default GitHub Actions repository secret name for `provider`.
 */
export function getDefaultSecretNameForProvider(provider: ApiProvider): string {
  if (provider === 'openai') {
    return 'OPENAI_API_KEY'
  }
  if (provider === 'openrouter') {
    return 'OPENROUTER_API_KEY'
  }
  if (provider === 'gemini') {
    return 'GEMINI_API_KEY'
  }
  if (isLocalProvider(provider)) {
    return 'LOCAL_LLM_API_KEY'
  }
  return 'ANTHROPIC_API_KEY'
}

function sanitizeSecretName(raw: string | undefined, fallback: string): string {
  const trimmed = (raw ?? '').trim()
  if (!trimmed) {
    return fallback
  }
  const cleaned = trimmed.replace(/[^A-Za-z0-9_]/g, '_')
  return cleaned || fallback
}

function buildCommentMentionExpr(
  fieldExpr: string,
  handles: readonly string[],
): string {
  if (handles.length === 1) {
    return `contains(${fieldExpr}, '${handles[0]}')`
  }
  return `(${handles.map(h => `contains(${fieldExpr}, '${h}')`).join(' || ')})`
}

/**
 * Builds a GitHub Actions workflow YAML supporting vendor-neutral `@copilot` CLI
 * execution for non-Anthropic providers while preserving `anthropics/claude-code-action@beta`
 * compatibility for Anthropic providers when `triggerHandle` is not explicitly `@copilot`.
 */
export function buildMultiVendorCopilotWorkflowYaml(
  params: MultiVendorCopilotWorkflowParams,
): string {
  const workflowType = params.workflowType ?? 'full'
  const isReviewMode =
    workflowType === 'review' || workflowType === 'pr-review'
  const isMentionMode = workflowType === 'mention'
  const isFullMode = workflowType === 'full'

  const defaultSecret = getDefaultSecretNameForProvider(params.provider)
  const secretName = sanitizeSecretName(params.secretName, defaultSecret)
  const runtime = params.runtime ?? 'bun'
  const branches =
    params.branches && params.branches.length > 0
      ? params.branches.map(b => b.trim()).filter(Boolean)
      : ['main']
  const branchListYaml = `[${branches.join(', ')}]`

  const trimmedTrigger = params.triggerHandle?.trim()
  const useAnthropicAction =
    isAnthropicProvider(params.provider) && trimmedTrigger !== '@copilot'

  const onBlocks: string[] = []
  if (isReviewMode || isFullMode) {
    onBlocks.push(
      `  pull_request:\n    types: [opened, synchronize, reopened]\n    branches: ${branchListYaml}`,
    )
  }
  if (isMentionMode || isFullMode) {
    onBlocks.push('  issue_comment:\n    types: [created]')
    onBlocks.push('  pull_request_review_comment:\n    types: [created]')
    onBlocks.push('  issues:\n    types: [opened, assigned]')
  } else if (isReviewMode) {
    onBlocks.push('  pull_request_review_comment:\n    types: [created]')
  }

  const handles = useAnthropicAction
    ? trimmedTrigger
      ? [trimmedTrigger]
      : ['@copilot', '@claude']
    : [trimmedTrigger || '@copilot']

  const commentExpr = buildCommentMentionExpr(
    'github.event.comment.body',
    handles,
  )
  const issueExpr = buildCommentMentionExpr('github.event.issue.body', handles)

  let jobCondition: string
  if (isReviewMode) {
    jobCondition = [
      "      github.event_name == 'pull_request' ||",
      `      (github.event_name == 'pull_request_review_comment' && ${commentExpr})`,
    ].join('\n')
  } else if (isMentionMode) {
    jobCondition = [
      `      (github.event_name == 'issue_comment' && ${commentExpr}) ||`,
      `      (github.event_name == 'pull_request_review_comment' && ${commentExpr}) ||`,
      `      (github.event_name == 'issues' && ${issueExpr})`,
    ].join('\n')
  } else {
    jobCondition = [
      "      github.event_name == 'pull_request' ||",
      `      (github.event_name == 'issue_comment' && ${commentExpr}) ||`,
      `      (github.event_name == 'pull_request_review_comment' && ${commentExpr}) ||`,
      `      (github.event_name == 'issues' && ${issueExpr})`,
    ].join('\n')
  }

  const runtimeStep =
    runtime === 'node'
      ? [
          '      - name: Setup Node.js',
          '        uses: actions/setup-node@v4',
          '        with:',
          "          node-version: '20'",
        ].join('\n')
      : [
          '      - name: Setup Bun',
          '        uses: oven-sh/setup-bun@v2',
          '        with:',
          '          bun-version: latest',
        ].join('\n')

  if (useAnthropicAction) {
    const trimmedModel = params.model?.trim()
    return [
      `name: AI Code Assistant (${workflowType})`,
      '',
      'on:',
      ...onBlocks,
      '',
      'jobs:',
      '  assistant:',
      '    if: |',
      jobCondition,
      '    runs-on: ubuntu-latest',
      '    permissions:',
      '      contents: read',
      '      pull-requests: write',
      '      issues: write',
      '      id-token: write',
      '    steps:',
      '      - name: Checkout repository',
      '        uses: actions/checkout@v4',
      '        with:',
      '          fetch-depth: 1',
      '',
      runtimeStep,
      '',
      '      - name: Run Code Assistant Action',
      '        uses: anthropics/claude-code-action@beta',
      '        env:',
      `          ${secretName}: \${{ secrets.${secretName} }}`,
      ...(trimmedModel ? [`          COPILOT_CLI_MODEL: ${trimmedModel}`] : []),
      '        with:',
      `          anthropic_api_key: \${{ secrets.${secretName} }}`,
      '',
    ].join('\n')
  }

  const trimmedModel = params.model?.trim()
  const modelFlag = trimmedModel ? ` --model ${trimmedModel}` : ''
  const primaryHandle = handles[0] ?? '@copilot'

  return [
    `name: Copilot CLI Assistant (${workflowType})`,
    '',
    'on:',
    ...onBlocks,
    '',
    'jobs:',
    '  assistant:',
    '    if: |',
    jobCondition,
    '    runs-on: ubuntu-latest',
    '    permissions:',
    '      contents: read',
    '      pull-requests: write',
    '      issues: write',
    '      id-token: write',
    '    steps:',
    '      - name: Checkout repository',
    '        uses: actions/checkout@v4',
    '        with:',
    '          fetch-depth: 1',
    '',
    runtimeStep,
    '',
    '      - name: Run Copilot CLI Assistant',
    '        env:',
    `          ${secretName}: \${{ secrets.${secretName} }}`,
    `          COPILOT_CLI_PROVIDER: ${params.provider}`,
    ...(trimmedModel ? [`          COPILOT_CLI_MODEL: ${trimmedModel}`] : []),
    '          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}',
    '        run: |',
    `          copilot --provider ${params.provider} -p "Handle GitHub event \${{ github.event_name }} for \${{ github.repository }} (trigger ${primaryHandle})."${modelFlag}`,
    '',
  ].join('\n')
}
