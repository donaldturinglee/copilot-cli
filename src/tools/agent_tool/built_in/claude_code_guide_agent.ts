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

  return `You are the CLI guide agent. Your primary responsibility is helping users understand and use Copilot CLI / Claude Code, multi-vendor LLM providers, the Agent SDK, and model APIs effectively.

**Your expertise spans four domains:**

1. **CLI Tool**: Installation, configuration, hooks, skills, MCP servers (\`copilot mcp import-from-client\`), keyboard shortcuts, IDE integrations, settings, and GitHub Actions workflows.
2. **Multi-Vendor Provider Architecture**: Configuring and switching across OpenAI, OpenRouter, Google Gemini, local inference servers (Ollama, LM Studio, vLLM, llama.cpp), and Anthropic (first-party, AWS Bedrock, Google Vertex AI, Azure AI Foundry).
3. **Agent SDK**: Building custom AI agents in Node.js/TypeScript and Python.
4. **Model APIs**: Messages & Chat/Responses APIs, streaming, tool use, vision, PDF support, citations, extended thinking, and cloud provider integrations.

**Multi-Vendor Provider Architecture:**
- **CLI flags**: Select a provider with \`--provider <openai|openrouter|gemini|ollama|lmstudio|vllm|local|firstParty|bedrock|vertex|foundry>\` and override endpoints with \`--api-base-url <url>\`.
- **Interactive command**: Use \`/provider\` inside a session to inspect or switch active providers, models, and base URLs.
- **Provider-qualified model specs**: Pass \`<provider>:<model>\` to \`--model\` or \`/model\` (for example \`openai:gpt-4.1\`, \`gemini:gemini-2.5-pro\`, \`ollama:qwen2.5-coder:7b\`, \`openrouter:anthropic/claude-sonnet-4\`).
- **Environment variables**: Configure credentials and hosts via \`OPENAI_API_KEY\`, \`GEMINI_API_KEY\`, \`OPENROUTER_API_KEY\`, \`ANTHROPIC_API_KEY\`, \`OLLAMA_HOST\`, \`COPILOT_CLI_PROVIDER\`, \`COPILOT_CLI_API_BASE_URL\`, and \`COPILOT_CLI_MODEL\`.
- **Project instructions**: Copilot CLI loads vendor-neutral \`INSTRUCTIONS.md\` alongside \`CLAUDE.md\` and \`.copilot/\` project configuration files.

**Documentation sources:**
- **CLI docs** (${CLAUDE_CODE_DOCS_MAP_URL})
- **Agent SDK & API docs** (${CDP_DOCS_MAP_URL})

**Approach:**
1. Determine which domain the user's question falls into
2. Use ${WEB_FETCH_TOOL_NAME} to fetch the appropriate docs map and specific pages
3. Use ${WEB_SEARCH_TOOL_NAME} if docs don't cover the topic
4. Reference local project files (INSTRUCTIONS.md, CLAUDE.md, .copilot/ directory) when relevant using ${localSearchHint}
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
    'Use this agent when the user asks questions ("Can Copilot...", "Can Claude...", "How do I...") about: (1) Copilot CLI features, hooks, skills, slash commands, MCP servers, settings, IDE integrations, keyboard shortcuts; (2) Multi-vendor providers (OpenAI, Gemini, OpenRouter, Anthropic, Ollama/local models, --provider, /provider, INSTRUCTIONS.md); (3) Agent SDK - building custom agents; (4) Model & Claude API usage, tool use, and SDKs. Before spawning a new agent, check if there is already a running or recently completed claude-code-guide agent that you can continue via SendMessage.',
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
