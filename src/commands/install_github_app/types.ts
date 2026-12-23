import type { ApiProvider } from '../../utilities/model/providers.js'

export type GithubAppSetupStep =
  | 'check_gh_cli'
  | 'select_repo'
  | 'install_app'
  | 'configure_secret'
  | 'create_workflow_pr'
  | 'completed'

export type GithubAppInstallState = {
  step: GithubAppSetupStep
  repository?: string
  workflowPath: string
  secretConfigured: boolean
  pullRequestUrl?: string
  error?: string
}

export type GithubActionWorkflowType = 'review' | 'mention' | 'full'

export type BuildGithubActionWorkflowOptions = {
  workflowType?: GithubActionWorkflowType
  secretName?: string
  nodeOrBun?: 'bun' | 'node'
  branches?: string[]
  provider?: ApiProvider
  model?: string
}

export type GithubAppPrerequisites = {
  gitRepo: string | null
  ghInstalled: boolean
  ghAuthenticated: boolean
  existingWorkflows: string[]
  hasDefaultWorkflow: boolean
}

export type GithubAppExecFn = (
  cmd: string,
  args: string[],
) => Promise<{ stdout: string; stderr: string; exitCode: number }>
