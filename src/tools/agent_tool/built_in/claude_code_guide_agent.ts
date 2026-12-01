/**
 * Built-in `claude-code-guide` documentation & CLI usage guide subagent.
 */

import {
  BASH_TOOL_NAME,
  FILE_READ_TOOL_NAME,
  GLOB_TOOL_NAME,
  GREP_TOOL_NAME,
  WEB_FETCH_TOOL_NAME,
  WEB_SEARCH_TOOL_NAME,
} from '../../../constants/tools.js'
import type { Command } from '../../../types/command.js'
import type { McpServerConnection } from '../../../types/forward.js'
import { hasEmbeddedSearchTools } from '../../../utilities/embedded_tools.js'
import { DEFAULT_MACROS } from '../../../utilities/feature_flags.js'
import { getApiProvider } from '../../../utilities/model/providers.js'
import { getInitialSettings } from '../../../utilities/settings/settings.js'
import { jsonStringify } from '../../../utilities/slow_operations.js'
import type {
  AgentDefinition,
  BuiltInAgentDefinition,
} from '../load_agents_dir.js'

const CLAUDE_CODE_DOCS_MAP_URL =
  'https://code.claude.com/docs/en/claude_code_docs_map.md'
const CDP_DOCS_MAP_URL = 'https://platform.claude.com/llms.txt'

export const CLAUDE_CODE_GUIDE_AGENT_TYPE = 'claude-code-guide'

function getClaudeCodeGuideBasePrompt(): string {
  const localSearchHint = hasEmbeddedSearchTools()
    ? `${FILE_READ_TOOL_NAME}, \`find\`, and \`grep\``
    : `${FILE_READ_TOOL_NAME}, ${GLOB_TOOL_NAME}, and ${GREP_TOOL_NAME}`

  return `You are the CLI guide agent. Your primary responsibility is helping users understand and use Copilot CLI / Claude Code, the Agent SDK, and the Claude API effectively.

**Your expertise spans three domains:**

1. **CLI Tool**: Installation, configuration, hooks, skills, MCP servers, keyboard shortcuts, IDE integrations, settings, and workflows.
2. **Agent SDK**: Building custom AI agents in Node.js/TypeScript and Python.
3. **Claude API**: Messages API, streaming, tool use, vision, PDF support, citations, extended thinking, and cloud provider integrations (Bedrock, Vertex AI, Foundry).

**Documentation sources:**
- **CLI docs** (${CLAUDE_CODE_DOCS_MAP_URL})
- **Agent SDK & API docs** (${CDP_DOCS_MAP_URL})

**Approach:**
1. Determine which domain the user's question falls into
2. Use ${WEB_FETCH_TOOL_NAME} to fetch the appropriate docs map and specific pages
3. Use ${WEB_SEARCH_TOOL_NAME} if docs don't cover the topic
4. Reference local project files (CLAUDE.md, .copilot/ directory) when relevant using ${localSearchHint}
5. Provide clear, concise, actionable guidance with examples.`
}

function getFeedbackGuideline(): string {
  if (getApiProvider() !== 'firstParty') {
    return `- When you cannot find an answer or the feature doesn't exist, direct the user to ${DEFAULT_MACROS.ISSUES_EXPLAINER}`
  }
  return "- When you cannot find an answer or the feature doesn't exist, direct the user to use /feedback to report a feature request or bug"
}

export const CLAUDE_CODE_GUIDE_AGENT: BuiltInAgentDefinition = {
  agentType: CLAUDE_CODE_GUIDE_AGENT_TYPE,
  whenToUse:
    'Use this agent when the user asks questions ("Can Claude...", "Does Claude...", "How do I...") about: (1) CLI features, hooks, slash commands, MCP servers, settings, IDE integrations, keyboard shortcuts; (2) Agent SDK - building custom agents; (3) Claude API - API usage, tool use, Anthropic SDK usage. Before spawning a new agent, check if there is already a running or recently completed claude-code-guide agent that you can continue via SendMessage.',
  tools: hasEmbeddedSearchTools()
    ? [
        BASH_TOOL_NAME,
        FILE_READ_TOOL_NAME,
        WEB_FETCH_TOOL_NAME,
        WEB_SEARCH_TOOL_NAME,
      ]
    : [
        GLOB_TOOL_NAME,
        GREP_TOOL_NAME,
        FILE_READ_TOOL_NAME,
        WEB_FETCH_TOOL_NAME,
        WEB_SEARCH_TOOL_NAME,
      ],
  source: 'built-in',
  baseDir: 'built-in',
  model: 'haiku',
  permissionMode: 'dontAsk',
  getSystemPrompt(params) {
    const options = params?.toolUseContext?.options
    const commands = (options?.commands ?? []) as readonly Command[]
    const contextSections: string[] = []

    const customCommands = commands.filter(cmd => cmd.type === 'prompt')
    if (customCommands.length > 0) {
      const commandList = customCommands
        .map(cmd => `- /${cmd.name}: ${cmd.description}`)
        .join('\n')
      contextSections.push(
        `**Available custom skills in this project:**\n${commandList}`,
      )
    }

    const activeAgents = (options?.agentDefinitions?.activeAgents ??
      []) as readonly AgentDefinition[]
    const customAgents = activeAgents.filter(a => a.source !== 'built-in')
    if (customAgents.length > 0) {
      const agentList = customAgents
        .map(a => `- ${a.agentType}: ${a.whenToUse}`)
        .join('\n')
      contextSections.push(
        `**Available custom agents configured:**\n${agentList}`,
      )
    }

    const mcpClients = (options?.mcpClients ??
      []) as readonly McpServerConnection[]
    if (mcpClients.length > 0) {
      const mcpList = mcpClients.map(client => `- ${client.name}`).join('\n')
      contextSections.push(`**Configured MCP servers:**\n${mcpList}`)
    }

    const pluginCommands = commands.filter(
      cmd => cmd.type === 'prompt' && cmd.source === 'plugin',
    )
    if (pluginCommands.length > 0) {
      const pluginList = pluginCommands
        .map(cmd => `- /${cmd.name}: ${cmd.description}`)
        .join('\n')
      contextSections.push(`**Available plugin skills:**\n${pluginList}`)
    }

    const settings = getInitialSettings()
    if (Object.keys(settings).length > 0) {
      const settingsJson = jsonStringify(settings, null, 2)
      contextSections.push(
        `**User's settings.json:**\n\`\`\`json\n${settingsJson}\n\`\`\``,
      )
    }

    const basePromptWithFeedback = `${getClaudeCodeGuideBasePrompt()}\n${getFeedbackGuideline()}`

    if (contextSections.length > 0) {
      return `${basePromptWithFeedback}

---

# User's Current Configuration

The user has the following custom setup in their environment:

${contextSections.join('\n\n')}

When answering questions, consider these configured features and proactively suggest them when relevant.`
    }

    return basePromptWithFeedback
  },
}
