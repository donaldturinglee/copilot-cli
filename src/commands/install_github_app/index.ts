import { mkdir, writeFile } from 'fs/promises'
import { dirname, join } from 'path'
import {
  GITHUB_ACTION_WORKFLOW_PATH,
  GITHUB_APP_INSTALL_URL,
} from '../../constants/github_app.js'
import type { Command, LocalCommandResult } from '../../types/command.js'
import { getCwd } from '../../utilities/cwd.js'
import { detectCurrentRepository } from '../../utilities/detect_repository.js'
import { DEFAULT_GITHUB_ACTION_WORKFLOW } from '../../utilities/github/workflow_templates.js'
import type { GithubAppInstallState } from './types.js'

export type { GithubAppInstallState }

export async function scaffoldGithubActionWorkflow(
  repoRoot: string,
): Promise<string> {
  const fullPath = join(repoRoot, GITHUB_ACTION_WORKFLOW_PATH)
  await mkdir(dirname(fullPath), { recursive: true })
  await writeFile(fullPath, DEFAULT_GITHUB_ACTION_WORKFLOW, 'utf8')
  return fullPath
}

async function callInstallGithubApp(args: string): Promise<LocalCommandResult> {
  const cwd = getCwd()
  const repo = (await detectCurrentRepository()) ?? (args.trim() || undefined)
  if (args.includes('--write-workflow')) {
    const written = await scaffoldGithubActionWorkflow(cwd)
    return {
      type: 'text',
      value: `Wrote GitHub Actions workflow to ${written}\nInstall the GitHub App at: ${GITHUB_APP_INSTALL_URL}`,
    }
  }
  return {
    type: 'text',
    value:
      `Install the Claude GitHub App${repo ? ` for ${repo}` : ''}:\n` +
      `  1. Visit ${GITHUB_APP_INSTALL_URL}\n` +
      `  2. Add ANTHROPIC_API_KEY to repository Actions secrets\n` +
      `  3. Re-run \`/install-github-app --write-workflow\` to scaffold ${GITHUB_ACTION_WORKFLOW_PATH}`,
  }
}

export const installGithubAppCommand: Command = {
  type: 'local',
  name: 'install-github-app',
  description: 'Set up the Claude GitHub Actions app and workflow for a repository',
  argumentHint: '[--write-workflow]',
  supportsNonInteractive: true,
  load: async () => ({ call: callInstallGithubApp }),
}
