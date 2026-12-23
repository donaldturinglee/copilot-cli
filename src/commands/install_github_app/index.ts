import { mkdir, readdir, stat, writeFile } from 'fs/promises'
import { basename, dirname, join } from 'path'
import {
  GITHUB_ACTION_WORKFLOW_PATH,
  GITHUB_API_KEY_SECRET_NAME,
  GITHUB_APP_INSTALL_URL,
} from '../../constants/github_app.js'
import type { Command, LocalCommandResult } from '../../types/command.js'
import { getCwd } from '../../utilities/cwd.js'
import {
  detectCurrentRepository,
  parseGitHubRepository,
} from '../../utilities/detect_repository.js'
import { execFileNoThrowWithCwd } from '../../utilities/exec_file_no_throw.js'
import {
  buildMultiVendorCopilotWorkflowYaml,
  DEFAULT_GITHUB_ACTION_WORKFLOW,
  getDefaultSecretNameForProvider,
} from '../../utilities/github/workflow_templates.js'
import {
  getApiProvider,
  isAnthropicProvider,
  normalizeProviderId,
  type ApiProvider,
} from '../../utilities/model/providers.js'
import type {
  BuildGithubActionWorkflowOptions,
  GithubActionWorkflowType,
  GithubAppExecFn,
  GithubAppInstallState,
  GithubAppPrerequisites,
  GithubAppSetupStep,
} from './types.js'
import {
  GithubAppSetupWizard,
  type GithubAppSetupWizardProps,
} from './wizard.js'

export type {
  BuildGithubActionWorkflowOptions,
  GithubActionWorkflowType,
  GithubAppExecFn,
  GithubAppInstallState,
  GithubAppPrerequisites,
  GithubAppSetupStep,
  GithubAppSetupWizardProps,
}
export { GithubAppSetupWizard }

function createDefaultGithubAppExec(cwd: string): GithubAppExecFn {
  return async (cmd: string, args: string[]) => {
    const res = await execFileNoThrowWithCwd(cmd, args, {
      cwd,
      timeout: 10_000,
    })
    return {
      stdout: res.stdout,
      stderr: res.stderr,
      exitCode: res.code,
    }
  }
}

let githubAppExecOverrideForTests: GithubAppExecFn | undefined

export function setGithubAppExecOverrideForTests(
  fn: GithubAppExecFn | undefined,
): void {
  githubAppExecOverrideForTests = fn
}

export async function inspectGithubAppPrerequisites(
  cwd: string,
  execFn?: GithubAppExecFn,
): Promise<GithubAppPrerequisites> {
  const run =
    execFn ?? githubAppExecOverrideForTests ?? createDefaultGithubAppExec(cwd)

  const [remoteRes, ghVersionRes] = await Promise.all([
    run('git', ['config', '--get', 'remote.origin.url']),
    run('gh', ['--version']),
  ])

  const gitRepo =
    remoteRes.exitCode === 0
      ? parseGitHubRepository(remoteRes.stdout.trim())
      : null

  const ghInstalled = ghVersionRes.exitCode === 0
  let ghAuthenticated = false
  if (ghInstalled) {
    const authRes = await run('gh', ['auth', 'status'])
    ghAuthenticated = authRes.exitCode === 0
  }

  const workflowsDir = join(cwd, '.github', 'workflows')
  let existingWorkflows: string[] = []
  try {
    const entries = await readdir(workflowsDir, { withFileTypes: true })
    existingWorkflows = entries
      .filter(
        e =>
          e.isFile() &&
          (e.name.endsWith('.yml') || e.name.endsWith('.yaml')),
      )
      .map(e => e.name)
      .sort()
  } catch {
    existingWorkflows = []
  }

  const defaultWorkflowFilename = basename(GITHUB_ACTION_WORKFLOW_PATH)
  let hasDefaultWorkflow = existingWorkflows.includes(defaultWorkflowFilename)
  if (!hasDefaultWorkflow) {
    try {
      const st = await stat(join(cwd, GITHUB_ACTION_WORKFLOW_PATH))
      hasDefaultWorkflow = st.isFile()
    } catch {
      hasDefaultWorkflow = false
    }
  }

  return {
    gitRepo,
    ghInstalled,
    ghAuthenticated,
    existingWorkflows,
    hasDefaultWorkflow,
  }
}

function sanitizeSecretIdentifier(
  raw: string | undefined,
  fallback: string = GITHUB_API_KEY_SECRET_NAME,
): string {
  const trimmed = (raw ?? '').trim()
  if (!trimmed) {
    return fallback
  }
  const cleaned = trimmed.replace(/[^A-Za-z0-9_]/g, '_')
  return cleaned || fallback
}

export function buildGithubActionWorkflowYaml(
  opts?: BuildGithubActionWorkflowOptions,
): string {
  const effectiveProvider: ApiProvider = opts?.provider ?? getApiProvider()
  const defaultSecret = getDefaultSecretNameForProvider(effectiveProvider)
  const workflowType: GithubActionWorkflowType = opts?.workflowType ?? 'full'
  const secretName = sanitizeSecretIdentifier(opts?.secretName, defaultSecret)
  const nodeOrBun = opts?.nodeOrBun ?? 'bun'

  if (!isAnthropicProvider(effectiveProvider)) {
    return buildMultiVendorCopilotWorkflowYaml({
      provider: effectiveProvider,
      workflowType,
      secretName,
      model: opts?.model,
      runtime: nodeOrBun,
      branches: opts?.branches,
    })
  }

  const branches =
    opts?.branches && opts.branches.length > 0
      ? opts.branches.map(b => b.trim()).filter(Boolean)
      : ['main']

  const branchListYaml = `[${branches.join(', ')}]`

  const onBlocks: string[] = []
  if (workflowType === 'review' || workflowType === 'full') {
    onBlocks.push(
      `  pull_request:\n    types: [opened, synchronize, reopened]\n    branches: ${branchListYaml}`,
    )
  }
  if (workflowType === 'mention' || workflowType === 'full') {
    onBlocks.push(`  issue_comment:\n    types: [created]`)
    onBlocks.push(`  pull_request_review_comment:\n    types: [created]`)
    onBlocks.push(`  issues:\n    types: [opened, assigned]`)
  } else if (workflowType === 'review') {
    onBlocks.push(`  pull_request_review_comment:\n    types: [created]`)
  }

  let jobCondition: string
  if (workflowType === 'review') {
    jobCondition = [
      `      github.event_name == 'pull_request' ||`,
      `      (github.event_name == 'pull_request_review_comment' && (contains(github.event.comment.body, '@copilot') || contains(github.event.comment.body, '@claude')))`,
    ].join('\n')
  } else if (workflowType === 'mention') {
    jobCondition = [
      `      (github.event_name == 'issue_comment' && (contains(github.event.comment.body, '@copilot') || contains(github.event.comment.body, '@claude'))) ||`,
      `      (github.event_name == 'pull_request_review_comment' && (contains(github.event.comment.body, '@copilot') || contains(github.event.comment.body, '@claude'))) ||`,
      `      (github.event_name == 'issues' && (contains(github.event.issue.body, '@copilot') || contains(github.event.issue.body, '@claude')))`,
    ].join('\n')
  } else {
    jobCondition = [
      `      github.event_name == 'pull_request' ||`,
      `      (github.event_name == 'issue_comment' && (contains(github.event.comment.body, '@copilot') || contains(github.event.comment.body, '@claude'))) ||`,
      `      (github.event_name == 'pull_request_review_comment' && (contains(github.event.comment.body, '@copilot') || contains(github.event.comment.body, '@claude'))) ||`,
      `      (github.event_name == 'issues' && (contains(github.event.issue.body, '@copilot') || contains(github.event.issue.body, '@claude')))`,
    ].join('\n')
  }

  const runtimeStep =
    nodeOrBun === 'node'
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
    '        with:',
    `          anthropic_api_key: \${{ secrets.${secretName} }}`,
    '',
  ].join('\n')
}

export async function scaffoldGithubActionWorkflow(
  repoRoot: string,
  opts?: BuildGithubActionWorkflowOptions,
): Promise<string> {
  const fullPath = join(repoRoot, GITHUB_ACTION_WORKFLOW_PATH)
  await mkdir(dirname(fullPath), { recursive: true })
  const yamlContent = opts
    ? buildGithubActionWorkflowYaml(opts)
    : DEFAULT_GITHUB_ACTION_WORKFLOW
  await writeFile(fullPath, yamlContent, 'utf8')
  return fullPath
}

export type ParsedInstallGithubAppArgs = {
  checkOnly: boolean
  writeWorkflow: boolean
  workflowType?: GithubActionWorkflowType
  secretName?: string
  repo?: string
  nodeOrBun?: 'bun' | 'node'
  provider?: ApiProvider
  model?: string
}

export function parseInstallGithubAppArgs(
  rawArgs: string,
): ParsedInstallGithubAppArgs {
  const tokens = rawArgs.trim().split(/\s+/).filter(Boolean)
  let checkOnly = false
  let writeWorkflow = false
  let workflowType: GithubActionWorkflowType | undefined
  let secretName: string | undefined
  let repo: string | undefined
  let nodeOrBun: 'bun' | 'node' | undefined
  let provider: ApiProvider | undefined
  let model: string | undefined

  const parseWorkflowType = (
    val: string | undefined,
  ): GithubActionWorkflowType | undefined => {
    if (val === 'review' || val === 'mention' || val === 'full') {
      return val
    }
    return undefined
  }

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!
    if (tok === '--check') {
      checkOnly = true
    } else if (tok === '--write-workflow') {
      writeWorkflow = true
    } else if (tok === '--workflow-type') {
      const parsed = parseWorkflowType(tokens[i + 1])
      if (parsed) {
        workflowType = parsed
        i++
      }
    } else if (tok.startsWith('--workflow-type=')) {
      const parsed = parseWorkflowType(tok.slice('--workflow-type='.length))
      if (parsed) {
        workflowType = parsed
      }
    } else if (tok === '--secret') {
      if (tokens[i + 1]) {
        secretName = tokens[i + 1]
        i++
      }
    } else if (tok.startsWith('--secret=')) {
      secretName = tok.slice('--secret='.length)
    } else if (tok === '--repo') {
      if (tokens[i + 1]) {
        repo = tokens[i + 1]
        i++
      }
    } else if (tok.startsWith('--repo=')) {
      repo = tok.slice('--repo='.length)
    } else if (tok === '--runtime') {
      const next = tokens[i + 1]
      if (next === 'bun' || next === 'node') {
        nodeOrBun = next
        i++
      }
    } else if (tok.startsWith('--runtime=')) {
      const val = tok.slice('--runtime='.length)
      if (val === 'bun' || val === 'node') {
        nodeOrBun = val
      }
    } else if (tok === '--provider') {
      const normalized = normalizeProviderId(tokens[i + 1])
      if (normalized) {
        provider = normalized
        i++
      }
    } else if (tok.startsWith('--provider=')) {
      const normalized = normalizeProviderId(tok.slice('--provider='.length))
      if (normalized) {
        provider = normalized
      }
    } else if (tok === '--model') {
      if (tokens[i + 1]) {
        model = tokens[i + 1]
        i++
      }
    } else if (tok.startsWith('--model=')) {
      const val = tok.slice('--model='.length).trim()
      if (val) {
        model = val
      }
    } else if (!tok.startsWith('--') && !repo && tok.includes('/')) {
      repo = tok
    }
  }

  return {
    checkOnly,
    writeWorkflow,
    ...(workflowType ? { workflowType } : {}),
    ...(secretName ? { secretName } : {}),
    ...(repo ? { repo } : {}),
    ...(nodeOrBun ? { nodeOrBun } : {}),
    ...(provider ? { provider } : {}),
    ...(model ? { model } : {}),
  }
}

async function callInstallGithubApp(args: string): Promise<LocalCommandResult> {
  const cwd = getCwd()
  const parsed = parseInstallGithubAppArgs(args)

  if (parsed.checkOnly) {
    const prereqs = await inspectGithubAppPrerequisites(cwd)
    const targetRepo = parsed.repo ?? prereqs.gitRepo ?? '(none detected)'
    const lines = [
      'GitHub App Setup Prerequisites:',
      `  • Repository: ${targetRepo}`,
      `  • gh CLI installed: ${prereqs.ghInstalled ? 'yes' : 'no'}`,
      `  • gh CLI authenticated: ${prereqs.ghAuthenticated ? 'yes' : 'no'}`,
      `  • Existing workflows: ${
        prereqs.existingWorkflows.length > 0
          ? prereqs.existingWorkflows.join(', ')
          : 'none'
      }`,
      `  • Default workflow (${GITHUB_ACTION_WORKFLOW_PATH}): ${
        prereqs.hasDefaultWorkflow ? 'present' : 'not created'
      }`,
    ]
    return { type: 'text', value: lines.join('\n') }
  }

  const repo = parsed.repo ?? (await detectCurrentRepository()) ?? undefined
  const effectiveProvider = parsed.provider ?? getApiProvider()
  const defaultSecret = getDefaultSecretNameForProvider(effectiveProvider)
  const secretName = sanitizeSecretIdentifier(parsed.secretName, defaultSecret)

  if (parsed.writeWorkflow) {
    const hasCustomOpts = Boolean(
      parsed.workflowType ||
        parsed.secretName ||
        parsed.nodeOrBun ||
        parsed.provider ||
        parsed.model ||
        !isAnthropicProvider(effectiveProvider),
    )
    const written = await scaffoldGithubActionWorkflow(
      cwd,
      hasCustomOpts
        ? {
            workflowType: parsed.workflowType ?? 'full',
            secretName,
            nodeOrBun: parsed.nodeOrBun ?? 'bun',
            provider: effectiveProvider,
            ...(parsed.model ? { model: parsed.model } : {}),
          }
        : undefined,
    )
    const details = [
      repo ? `repository: ${repo}` : null,
      parsed.workflowType ? `mode: ${parsed.workflowType}` : null,
      parsed.provider ? `provider: ${parsed.provider}` : null,
      `secret: ${secretName}`,
    ]
      .filter(Boolean)
      .join(', ')
    return {
      type: 'text',
      value: `Wrote GitHub Actions workflow to ${written} (${details})\nInstall the GitHub App at: ${GITHUB_APP_INSTALL_URL}`,
    }
  }

  return {
    type: 'text',
    value:
      `Install the GitHub App${repo ? ` for ${repo}` : ''}:\n` +
      `  1. Visit ${GITHUB_APP_INSTALL_URL}\n` +
      `  2. Add ${secretName} to repository Actions secrets\n` +
      `  3. Run \`/install-github-app --check\` to verify local prerequisites\n` +
      `  4. Run \`/install-github-app --write-workflow${
        parsed.workflowType ? ` --workflow-type ${parsed.workflowType}` : ''
      }${parsed.provider ? ` --provider ${parsed.provider}` : ''}${
        parsed.model ? ` --model ${parsed.model}` : ''
      }${parsed.secretName ? ` --secret ${secretName}` : ''}\` to scaffold ${GITHUB_ACTION_WORKFLOW_PATH}`,
  }
}

export const installGithubAppCommand: Command = {
  type: 'local',
  name: 'install-github-app',
  description:
    'Set up the GitHub Actions app, prerequisite checks, and workflow for a repository',
  argumentHint:
    '[--check] [--write-workflow] [--workflow-type <review|mention|full>] [--provider <id>] [--model <id>] [--secret <NAME>] [--repo <owner/repo>]',
  supportsNonInteractive: true,
  load: async () => ({ call: callInstallGithubApp }),
}
