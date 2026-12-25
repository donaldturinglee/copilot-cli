/**
 * Vendor-neutral GitHub Actions workflow templates for Copilot CLI setups.
 */

import { isLocalProvider, type ApiProvider } from '../model/providers.js'

export const DEFAULT_GITHUB_ACTION_WORKFLOW = `name: Copilot CLI Assistant

on:
  issue_comment:
    types: [created]
  pull_request_review_comment:
    types: [created]
  issues:
    types: [opened, assigned]

jobs:
  assistant:
    if: |
      (github.event_name == 'issue_comment' && contains(github.event.comment.body, '@copilot')) ||
      (github.event_name == 'pull_request_review_comment' && contains(github.event.comment.body, '@copilot')) ||
      (github.event_name == 'issues' && contains(github.event.issue.body, '@copilot'))
    runs-on: ubuntu-latest
    permissions:
      contents: read
      pull-requests: write
      issues: write
    steps:
      - name: Checkout repository
        uses: actions/checkout@v4
        with:
          fetch-depth: 1

      - name: Setup Bun
        uses: oven-sh/setup-bun@v2
        with:
          bun-version: latest

      - name: Run Copilot CLI
        env:
          COPILOT_CLI_API_KEY: \${{ secrets.COPILOT_CLI_API_KEY }}
          GH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
        run: |
          copilot -p "Handle GitHub event \${{ github.event_name }} for \${{ github.repository }}."
`

export interface MultiVendorCopilotWorkflowParams {
  provider: ApiProvider
  workflowType?: 'mention' | 'pr-review' | 'review' | 'full'
  secretName?: string
  model?: string
  runtime?: 'bun' | 'node'
  triggerHandle?: string
  branches?: readonly string[]
}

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
  const handles = [trimmedTrigger || '@copilot']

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
