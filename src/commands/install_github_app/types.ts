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
