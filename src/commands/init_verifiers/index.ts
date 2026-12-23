import type { ContentBlockParam } from '@anthropic-ai/sdk/resources/index.mjs'
import { readdir, readFile, stat } from 'fs/promises'
import { join, resolve } from 'path'
import type { Command } from '../../types/command.js'
import type { ToolUseContext } from '../../types/forward.js'
import { getCwd } from '../../utilities/cwd.js'
import { safeParseJson } from '../../utilities/json.js'

export type VerifierKind = 'web-playwright' | 'api-http' | 'cli-harness'

export type SuggestedVerifier = {
  kind: VerifierKind
  name: string
  rationale: string
}

export type VerifierTargetDetection = {
  hasWebFrontend: boolean
  hasHttpApi: boolean
  hasCliBinary: boolean
  detectedFrameworks: string[]
  suggestedVerifiers: SuggestedVerifier[]
}

const WEB_PACKAGE_SIGNALS: ReadonlyArray<[string, string]> = [
  ['next', 'Next.js'],
  ['react', 'React'],
  ['react-dom', 'React'],
  ['vue', 'Vue'],
  ['nuxt', 'Nuxt'],
  ['svelte', 'Svelte'],
  ['@sveltejs/kit', 'SvelteKit'],
  ['@angular/core', 'Angular'],
  ['astro', 'Astro'],
  ['vite', 'Vite'],
  ['@remix-run/react', 'Remix'],
  ['remix', 'Remix'],
  ['solid-js', 'SolidJS'],
  ['@playwright/test', 'Playwright'],
  ['playwright', 'Playwright'],
  ['cypress', 'Cypress'],
]

const API_PACKAGE_SIGNALS: ReadonlyArray<[string, string]> = [
  ['express', 'Express'],
  ['fastify', 'Fastify'],
  ['@nestjs/core', 'NestJS'],
  ['koa', 'Koa'],
  ['hono', 'Hono'],
  ['@hono/node-server', 'Hono'],
  ['@trpc/server', 'tRPC'],
  ['@apollo/server', 'Apollo GraphQL'],
  ['apollo-server', 'Apollo GraphQL'],
  ['graphql-yoga', 'GraphQL Yoga'],
  ['elysia', 'Elysia'],
]

const CLI_PACKAGE_SIGNALS: ReadonlyArray<[string, string]> = [
  ['commander', 'Commander'],
  ['@commander-js/extra-typings', 'Commander'],
  ['yargs', 'Yargs'],
  ['cac', 'CAC'],
  ['clipanion', 'Clipanion'],
  ['oclif', 'oclif'],
  ['@oclif/core', 'oclif'],
  ['ink', 'Ink'],
  ['@clack/prompts', 'Clack'],
  ['meow', 'Meow'],
]

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await stat(targetPath)
    return true
  } catch {
    return false
  }
}

async function readTextIfExists(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, 'utf8')
  } catch {
    return null
  }
}

async function collectScanDirectories(rootDir: string): Promise<string[]> {
  const dirs: string[] = [rootDir]
  for (const container of ['packages', 'apps', 'services']) {
    const containerPath = join(rootDir, container)
    try {
      const entries = await readdir(containerPath, { withFileTypes: true })
      for (const entry of entries.slice(0, 12)) {
        if (entry.isDirectory()) {
          dirs.push(join(containerPath, entry.name))
        }
      }
    } catch {
      // Optional monorepo subdirectory not present
    }
  }
  return dirs
}

export async function detectVerifierTargets(
  cwd: string,
): Promise<VerifierTargetDetection> {
  let hasWebFrontend = false
  let hasHttpApi = false
  let hasCliBinary = false
  const frameworks = new Set<string>()
  const webReasons: string[] = []
  const apiReasons: string[] = []
  const cliReasons: string[] = []

  const dirsToInspect = await collectScanDirectories(cwd)

  for (const dir of dirsToInspect) {
    // 1. Inspect package.json
    const pkgRaw = await readTextIfExists(join(dir, 'package.json'))
    if (pkgRaw) {
      const pkg = safeParseJson(pkgRaw, false) as {
        bin?: unknown
        scripts?: Record<string, unknown>
        dependencies?: Record<string, unknown>
        devDependencies?: Record<string, unknown>
        peerDependencies?: Record<string, unknown>
      } | null

      if (pkg && typeof pkg === 'object') {
        const allDeps = new Set<string>([
          ...Object.keys(pkg.dependencies ?? {}),
          ...Object.keys(pkg.devDependencies ?? {}),
          ...Object.keys(pkg.peerDependencies ?? {}),
        ])

        for (const [dep, label] of WEB_PACKAGE_SIGNALS) {
          if (allDeps.has(dep)) {
            // Only treat @playwright/test alone as web if not purely a CLI test runner,
            // though Playwright almost always targets a web UI.
            hasWebFrontend = true
            frameworks.add(label)
            webReasons.push(`${label} (${dep})`)
          }
        }

        for (const [dep, label] of API_PACKAGE_SIGNALS) {
          if (allDeps.has(dep)) {
            hasHttpApi = true
            frameworks.add(label)
            apiReasons.push(`${label} (${dep})`)
          }
        }

        for (const [dep, label] of CLI_PACKAGE_SIGNALS) {
          if (allDeps.has(dep)) {
            hasCliBinary = true
            frameworks.add(label)
            cliReasons.push(`${label} (${dep})`)
          }
        }

        const binField = pkg.bin
        if (
          (typeof binField === 'string' && binField.trim().length > 0) ||
          (binField &&
            typeof binField === 'object' &&
            Object.keys(binField as Record<string, unknown>).length > 0)
        ) {
          hasCliBinary = true
          cliReasons.push('package.json bin entry')
        }

        const scripts = pkg.scripts ?? {}
        const devScript =
          typeof scripts['dev'] === 'string' ? scripts['dev'] : ''
        if (
          /\b(vite|next|nuxt|astro|webpack-dev-server|react-scripts|ng\s+serve)\b/.test(
            devScript,
          )
        ) {
          hasWebFrontend = true
          webReasons.push(`dev script (${devScript})`)
        }
      }
    }

    // 2. Inspect pyproject.toml
    const pyprojectRaw = await readTextIfExists(join(dir, 'pyproject.toml'))
    if (pyprojectRaw) {
      const lower = pyprojectRaw.toLowerCase()
      const pyApiSignals: ReadonlyArray<[RegExp, string]> = [
        [/\bfastapi\b/, 'FastAPI'],
        [/\bflask\b/, 'Flask'],
        [/\bdjango\b/, 'Django'],
        [/\bstarlette\b/, 'Starlette'],
        [/\blitestar\b/, 'Litestar'],
        [/\baiohttp\b/, 'aiohttp'],
      ]
      for (const [re, label] of pyApiSignals) {
        if (re.test(lower)) {
          hasHttpApi = true
          frameworks.add(label)
          apiReasons.push(`${label} in pyproject.toml`)
        }
      }

      const pyWebSignals: ReadonlyArray<[RegExp, string]> = [
        [/\bstreamlit\b/, 'Streamlit'],
        [/\bgradio\b/, 'Gradio'],
        [/\bnicegui\b/, 'NiceGUI'],
        [/\breflex\b/, 'Reflex'],
      ]
      for (const [re, label] of pyWebSignals) {
        if (re.test(lower)) {
          hasWebFrontend = true
          frameworks.add(label)
          webReasons.push(`${label} in pyproject.toml`)
        }
      }

      const pyCliSignals: ReadonlyArray<[RegExp, string]> = [
        [/\btyper\b/, 'Typer'],
        [/\bclick\b/, 'Click'],
        [/\btextual\b/, 'Textual'],
      ]
      for (const [re, label] of pyCliSignals) {
        if (re.test(lower)) {
          hasCliBinary = true
          frameworks.add(label)
          cliReasons.push(`${label} in pyproject.toml`)
        }
      }
      if (/\[project\.scripts\]|\[tool\.poetry\.scripts\]/.test(lower)) {
        hasCliBinary = true
        cliReasons.push('pyproject.toml scripts entry')
      }
    }

    // 3. Inspect Cargo.toml
    const cargoRaw = await readTextIfExists(join(dir, 'Cargo.toml'))
    if (cargoRaw) {
      const lower = cargoRaw.toLowerCase()
      const rustApiSignals: ReadonlyArray<[RegExp, string]> = [
        [/\baxum\b/, 'Axum'],
        [/\bactix-web\b/, 'Actix Web'],
        [/\brocket\b/, 'Rocket'],
        [/\bwarp\b/, 'Warp'],
      ]
      for (const [re, label] of rustApiSignals) {
        if (re.test(lower)) {
          hasHttpApi = true
          frameworks.add(label)
          apiReasons.push(`${label} in Cargo.toml`)
        }
      }

      const rustWebSignals: ReadonlyArray<[RegExp, string]> = [
        [/\bleptos\b/, 'Leptos'],
        [/\byew\b/, 'Yew'],
        [/\bdioxus\b/, 'Dioxus'],
        [/\btauri\b/, 'Tauri'],
      ]
      for (const [re, label] of rustWebSignals) {
        if (re.test(lower)) {
          hasWebFrontend = true
          frameworks.add(label)
          webReasons.push(`${label} in Cargo.toml`)
        }
      }

      const rustCliSignals: ReadonlyArray<[RegExp, string]> = [
        [/\bclap\b/, 'Clap'],
        [/\bratatu\b|\bratatui\b/, 'Ratatui'],
        [/\bstructopt\b/, 'StructOpt'],
      ]
      for (const [re, label] of rustCliSignals) {
        if (re.test(lower)) {
          hasCliBinary = true
          frameworks.add(label)
          cliReasons.push(`${label} in Cargo.toml`)
        }
      }
      if (/\[\[bin\]\]/.test(lower) || (await pathExists(join(dir, 'src', 'main.rs')))) {
        hasCliBinary = true
        cliReasons.push('Rust binary target')
      }
    }

    // 4. Inspect go.mod
    const goModRaw = await readTextIfExists(join(dir, 'go.mod'))
    if (goModRaw) {
      const goApiSignals: ReadonlyArray<[RegExp, string]> = [
        [/github\.com\/gin-gonic\/gin/, 'Gin'],
        [/github\.com\/gofiber\/fiber/, 'Fiber'],
        [/github\.com\/labstack\/echo/, 'Echo'],
        [/github\.com\/go-chi\/chi/, 'Chi'],
        [/github\.com\/gorilla\/mux/, 'Gorilla Mux'],
      ]
      for (const [re, label] of goApiSignals) {
        if (re.test(goModRaw)) {
          hasHttpApi = true
          frameworks.add(label)
          apiReasons.push(`${label} in go.mod`)
        }
      }

      const goCliSignals: ReadonlyArray<[RegExp, string]> = [
        [/github\.com\/spf13\/cobra/, 'Cobra'],
        [/github\.com\/urfave\/cli/, 'urfave/cli'],
        [/github\.com\/charmbracelet\/bubbletea/, 'Bubble Tea'],
      ]
      for (const [re, label] of goCliSignals) {
        if (re.test(goModRaw)) {
          hasCliBinary = true
          frameworks.add(label)
          cliReasons.push(`${label} in go.mod`)
        }
      }
      if (await pathExists(join(dir, 'cmd'))) {
        hasCliBinary = true
        cliReasons.push('Go cmd/ directory')
      }
    }

    // 5. Inspect directory layout signals
    const webLayoutChecks = [
      'src/pages',
      'pages',
      'public/index.html',
      'index.html',
      'app/page.tsx',
      'app/page.jsx',
      'app/layout.tsx',
      'src/app/page.tsx',
      'src/app/layout.tsx',
    ]
    for (const rel of webLayoutChecks) {
      if (await pathExists(join(dir, rel))) {
        hasWebFrontend = true
        webReasons.push(`${rel} layout`)
      }
    }
    // Check `app/` directory with web routes if not just a desktop/cli folder
    if (!hasWebFrontend && (await pathExists(join(dir, 'app')))) {
      try {
        const appFiles = await readdir(join(dir, 'app'))
        if (
          appFiles.some(name =>
            /^(page|layout|root|routes)\.(tsx|jsx|ts|js|vue|svelte)$/.test(name),
          )
        ) {
          hasWebFrontend = true
          webReasons.push('app/ router directory')
        }
      } catch {
        // Ignore unreadable app/
      }
    }

    const apiLayoutChecks = [
      'routes',
      'src/routes',
      'api',
      'src/api',
      'controllers',
      'src/controllers',
      'app/api',
      'src/app/api',
    ]
    for (const rel of apiLayoutChecks) {
      if (await pathExists(join(dir, rel))) {
        hasHttpApi = true
        apiReasons.push(`${rel} directory`)
      }
    }

    const cliLayoutChecks = [
      'bin',
      'src/entrypoints',
      'src/cli.ts',
      'src/cli.tsx',
      'src/cli/index.ts',
    ]
    for (const rel of cliLayoutChecks) {
      if (await pathExists(join(dir, rel))) {
        hasCliBinary = true
        cliReasons.push(`${rel} entrypoint`)
      }
    }
  }

  const suggestedVerifiers: SuggestedVerifier[] = []
  if (hasWebFrontend) {
    suggestedVerifiers.push({
      kind: 'web-playwright',
      name: 'verifier-playwright',
      rationale: `Detected web frontend signals (${Array.from(new Set(webReasons)).slice(0, 3).join(', ')}); use Playwright headless browser automation for end-to-end UI verification.`,
    })
  }
  if (hasHttpApi) {
    suggestedVerifiers.push({
      kind: 'api-http',
      name: 'verifier-api',
      rationale: `Detected HTTP/API service signals (${Array.from(new Set(apiReasons)).slice(0, 3).join(', ')}); verify live endpoints, status codes, and payloads over HTTP.`,
    })
  }
  if (hasCliBinary) {
    suggestedVerifiers.push({
      kind: 'cli-harness',
      name: 'verifier-cli',
      rationale: `Detected CLI entrypoint signals (${Array.from(new Set(cliReasons)).slice(0, 3).join(', ')}); verify interactive and non-interactive terminal execution via a CLI harness.`,
    })
  }

  return {
    hasWebFrontend,
    hasHttpApi,
    hasCliBinary,
    detectedFrameworks: Array.from(frameworks),
    suggestedVerifiers,
  }
}

export function buildInitVerifiersPrompt(
  targetCwd: string,
  detection: VerifierTargetDetection,
  extraInstructions?: string,
): string {
  const detectedSummaryLines: string[] = [
    `- **Workspace root**: \`${targetCwd}\``,
    `- **Web Frontend detected**: ${detection.hasWebFrontend ? 'Yes' : 'No'}`,
    `- **HTTP API detected**: ${detection.hasHttpApi ? 'Yes' : 'No'}`,
    `- **CLI Binary detected**: ${detection.hasCliBinary ? 'Yes' : 'No'}`,
    `- **Detected frameworks/tools**: ${
      detection.detectedFrameworks.length > 0
        ? detection.detectedFrameworks.join(', ')
        : 'None automatically identified'
    }`,
  ]

  const recommendationsSection =
    detection.suggestedVerifiers.length > 0
      ? detection.suggestedVerifiers
          .map(
            v =>
              `- **\`${v.name}\`** (\`${v.kind}\`): ${v.rationale}`,
          )
          .join('\n')
      : '- No specific web/API/CLI framework was auto-detected; inspect top-level scripts and ask the user which functional surface (`verifier-playwright`, `verifier-api`, or `verifier-cli`) to scaffold.'

  return [
    '## Goal: Scaffold Functional E2E Verifier Skills (`.copilot/skills/`)',
    '',
    'Create one or more project-tailored end-to-end verifier skills under `.copilot/skills/<verifier-name>/SKILL.md` so automated verification agents can exercise real runtime behavior after code changes.',
    '',
    '**Important**: Do NOT create verifier skills that merely wrap unit tests or static typecheckers. Focus strictly on functional E2E verification (Playwright browser UI flows, live HTTP API requests, and CLI terminal harnesses).',
    '',
    '## Workspace Auto-Detection Summary',
    ...detectedSummaryLines,
    '',
    '### Recommended Verifiers',
    recommendationsSection,
    '',
    '## Implementation Steps',
    '1. **Confirm Runtime Details**: Inspect `package.json` / project manifests to determine exact startup commands, ports, readiness signals, CLI binary invocation paths, and whether authentication env vars (e.g. `TEST_USER`, `TEST_TOKEN`) are needed.',
    '2. **Scaffold Skill Files**: For each verifier, create `.copilot/skills/<verifier-name>/SKILL.md` (note: the skill directory name MUST include `verifier` for automatic verifier discovery).',
    '3. **Include Complete Skill Frontmatter & Sections**:',
    '   - YAML frontmatter with `name`, `description`, and `allowed-tools` tailored to the verifier kind:',
    '     - `web-playwright`: Playwright browser automation (`mcp__playwright__*`, package manager dev server startup, `Read`, `Glob`, `Grep`)',
    '     - `api-http`: HTTP request execution (`Bash(curl:*)`, server startup, `Read`, `Glob`, `Grep`)',
    '     - `cli-harness`: CLI binary / terminal session harness (`Bash`, `Tmux` if interactive, `Read`, `Glob`, `Grep`)',
    '   - Sections covering **Project Context**, **Setup & Teardown**, **Authentication** (if applicable), **Step-by-Step PASS/FAIL Reporting**, and **Self-Update Rules** when ports or startup commands change.',
    '4. **Summarize Created Verifiers**: Report each created `.copilot/skills/<verifier-name>/SKILL.md` path and how to invoke or customize it.',
    ...(extraInstructions
      ? ['', `## Additional User Instructions\n${extraInstructions}`]
      : []),
  ].join('\n')
}

export const initVerifiersCommand: Command = {
  type: 'prompt',
  name: 'init-verifiers',
  description:
    'Analyze the workspace and scaffold functional E2E verifier skills under .copilot/skills/',
  argumentHint: '[directory-or-notes]',
  progressMessage: 'Analyzing workspace for E2E verifier targets…',
  contentLength: 0,
  source: 'builtin',
  async getPromptForCommand(
    args: string,
    _context: ToolUseContext,
  ): Promise<ContentBlockParam[]> {
    const baseCwd = getCwd()
    const trimmed = args.trim()
    let targetCwd = baseCwd
    let extraInstructions: string | undefined

    if (trimmed) {
      const candidateDir = resolve(baseCwd, trimmed)
      try {
        const st = await stat(candidateDir)
        if (st.isDirectory()) {
          targetCwd = candidateDir
        } else {
          extraInstructions = trimmed
        }
      } catch {
        extraInstructions = trimmed
      }
    }

    const detection = await detectVerifierTargets(targetCwd)
    return [
      {
        type: 'text',
        text: buildInitVerifiersPrompt(targetCwd, detection, extraInstructions),
      },
    ]
  },
}
