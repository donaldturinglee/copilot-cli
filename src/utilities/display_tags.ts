const SYSTEM_REMINDER_RE = /<system-reminder>[\s\S]*?<\/system-reminder>/g
const LOCAL_STDOUT_RE = /<local-command-stdout>([\s\S]*?)<\/local-command-stdout>/
const LOCAL_STDERR_RE = /<local-command-stderr>([\s\S]*?)<\/local-command-stderr>/
const COMMAND_NAME_RE = /<command-name>([\s\S]*?)<\/command-name>/
const COMMAND_MESSAGE_RE = /<command-message>([\s\S]*?)<\/command-message>/
const COMMAND_ARGS_RE = /<command-args>([\s\S]*?)<\/command-args>/
const BASH_INPUT_RE = /<bash-input>([\s\S]*?)<\/bash-input>/
const BASH_STDOUT_RE = /<bash-stdout>([\s\S]*?)<\/bash-stdout>/
const BASH_STDERR_RE = /<bash-stderr>([\s\S]*?)<\/bash-stderr>/
const USER_MEMORY_INPUT_RE =
  /<user-memory-input>([\s\S]*?)<\/user-memory-input>/
const SKILL_FORMAT_RE = /<skill-format>([\s\S]*?)<\/skill-format>/
const TASK_NOTIFICATION_RE =
  /<task-notification>([\s\S]*?)<\/task-notification>/
const TEAMMATE_MESSAGE_RE =
  /<teammate-message([^>]*)>([\s\S]*?)<\/teammate-message>/

export function stripSystemReminders(text: string): string {
  return text.replace(SYSTEM_REMINDER_RE, '').trim()
}

export function extractTagContent(
  text: string,
  tagName: string,
): string | null {
  const re = new RegExp(`<${tagName}>([\\s\\S]*?)<\\/${tagName}>`)
  const m = re.exec(text)
  return m ? m[1]! : null
}

export type ParsedTaskNotification = {
  taskId?: string
  status?: string
  summary: string
}

export type ParsedTeammateMessage = {
  teammateId: string
  color?: string
  summary?: string
  content: string
}

export type ParsedDisplayTags = {
  commandName?: string
  commandArgs?: string
  bashInput?: string
  memoryInput?: string
  isSkillFormat?: boolean
  localStdout?: string
  localStderr?: string
  bashStdout?: string
  bashStderr?: string
  taskNotification?: ParsedTaskNotification
  teammateMessage?: ParsedTeammateMessage
  plainText: string
}

export function parseDisplayTags(raw: string): ParsedDisplayTags {
  const cleaned = stripSystemReminders(raw)

  const taskBlock = TASK_NOTIFICATION_RE.exec(cleaned)?.[1]
  let taskNotification: ParsedTaskNotification | undefined
  if (taskBlock !== undefined) {
    const taskId = extractTagContent(taskBlock, 'task-id')?.trim() || undefined
    const status = extractTagContent(taskBlock, 'status')?.trim() || undefined
    const summary =
      extractTagContent(taskBlock, 'summary')?.trim() ||
      taskBlock.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() ||
      'Background task updated'
    taskNotification = { taskId, status, summary }
  }

  const tmMatch = TEAMMATE_MESSAGE_RE.exec(cleaned)
  let teammateMessage: ParsedTeammateMessage | undefined
  if (tmMatch) {
    const attrs = tmMatch[1] ?? ''
    const body = (tmMatch[2] ?? '').trim()
    const idMatch = /teammate_id="([^"]+)"/.exec(attrs)
    const colorMatch = /color="([^"]+)"/.exec(attrs)
    const summaryMatch = /summary="([^"]+)"/.exec(attrs)
    teammateMessage = {
      teammateId: idMatch?.[1] ?? 'teammate',
      color: colorMatch?.[1],
      summary: summaryMatch?.[1],
      content: body,
    }
  }

  const commandName =
    COMMAND_NAME_RE.exec(cleaned)?.[1]?.trim() ||
    COMMAND_MESSAGE_RE.exec(cleaned)?.[1]?.trim()
  const commandArgs = COMMAND_ARGS_RE.exec(cleaned)?.[1]?.trim()
  const bashInput = BASH_INPUT_RE.exec(cleaned)?.[1]?.trim()
  const memoryInput = USER_MEMORY_INPUT_RE.exec(cleaned)?.[1]?.trim()
  const isSkillFormat =
    SKILL_FORMAT_RE.exec(cleaned)?.[1]?.trim().toLowerCase() === 'true'
  const localStdout = LOCAL_STDOUT_RE.exec(cleaned)?.[1]
  const localStderr = LOCAL_STDERR_RE.exec(cleaned)?.[1]
  const bashStdout = BASH_STDOUT_RE.exec(cleaned)?.[1]
  const bashStderr = BASH_STDERR_RE.exec(cleaned)?.[1]

  const plainText = cleaned
    .replace(TASK_NOTIFICATION_RE, '')
    .replace(TEAMMATE_MESSAGE_RE, '')
    .replace(COMMAND_NAME_RE, '')
    .replace(COMMAND_MESSAGE_RE, '')
    .replace(COMMAND_ARGS_RE, '')
    .replace(BASH_INPUT_RE, '')
    .replace(USER_MEMORY_INPUT_RE, '')
    .replace(SKILL_FORMAT_RE, '')
    .replace(LOCAL_STDOUT_RE, '')
    .replace(LOCAL_STDERR_RE, '')
    .replace(BASH_STDOUT_RE, '')
    .replace(BASH_STDERR_RE, '')
    .trim()

  return {
    commandName: bashInput ? `!${bashInput}` : commandName,
    commandArgs,
    bashInput,
    memoryInput,
    isSkillFormat: isSkillFormat || undefined,
    localStdout,
    localStderr,
    bashStdout,
    bashStderr,
    taskNotification,
    teammateMessage,
    plainText,
  }
}
