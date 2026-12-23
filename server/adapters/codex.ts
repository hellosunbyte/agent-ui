import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import type { ToolPart } from '../../shared/types.ts'
import type { Adapter, TurnInput } from './types.ts'
import { capOutput, contentText, jsonLines, oneLine } from './util.ts'
import type { Json } from './util.ts'
import { SESSION_GONE_TEXT } from './claude.ts'

const SANDBOX = { ask: 'read-only', plan: 'read-only', auto: 'read-only', 'auto-edit': 'workspace-write', full: 'danger-full-access' } as const
const SESSION_GONE = /no rollout found|(thread|session|conversation) not found/i

/** `/bin/zsh -lc 'echo hi'` -> `echo hi` */
function innerCommand(command: string): string {
  const m = /^(?:\S*\/)?(?:ba|z|da)?sh -l?c ([\s\S]+)$/.exec(command)
  if (!m) return command
  const s = m[1].trim()
  if (s.length > 1 && s.startsWith("'") && s.endsWith("'")) return s.slice(1, -1).replaceAll(`'\\''`, "'").replaceAll(`'"'"'`, "'")
  if (s.length > 1 && s.startsWith('"') && s.endsWith('"')) return s.slice(1, -1).replace(/\\(["\\$`])/g, '$1')
  return s
}

/** API errors arrive as JSON inside the message. */
function errorText(message: unknown): string {
  if (typeof message !== 'string') return ''
  try {
    const inner = JSON.parse(message)
    return inner?.error?.message ?? inner?.message ?? inner?.detail ?? message
  } catch {
    return message
  }
}

function toolPart(item: Json, finished: boolean): ToolPart | null {
  const failed = item.status === 'failed' || item.status === 'declined' || !!item.error || (typeof item.exit_code === 'number' && item.exit_code !== 0)
  const base = { type: 'tool' as const, id: String(item.id), status: finished ? (failed ? 'error' as const : 'done' as const) : 'running' as const }
  switch (item.type) {
    case 'command_execution': {
      const command = innerCommand(String(item.command ?? ''))
      return { ...base, name: 'shell', title: oneLine(command), input: { command }, output: capOutput(String(item.aggregated_output ?? '')) }
    }
    case 'file_change': {
      const changes: Json[] = Array.isArray(item.changes) ? item.changes : []
      return {
        ...base, name: 'apply_patch', title: oneLine(changes.map((c) => c.path).join(', ')) || 'Edit files', input: { changes },
        output: changes.map((c) => `${c.kind ?? 'update'} ${c.path}`).join('\n'),
      }
    }
    case 'mcp_tool_call':
      return {
        ...base, name: `${item.server}.${item.tool}`, title: `${item.server}.${item.tool}`, input: item.arguments ?? {},
        output: capOutput(item.error ? errorText(item.error.message ?? String(item.error)) : contentText(item.result?.content)),
      }
    case 'web_search':
      return { ...base, name: 'web_search', title: oneLine(String(item.query ?? '')) || 'Web search', input: { query: item.query }, output: '' }
    case 'todo_list': {
      const items: Json[] = Array.isArray(item.items) ? item.items : []
      return {
        ...base, name: 'update_plan', title: `${items.filter((t) => t.completed).length} of ${items.length} done`, input: { items },
        output: items.map((t) => `${t.completed ? '[x]' : '[ ]'} ${t.text}`).join('\n'),
      }
    }
    default: return null
  }
}

/** The option for our instructions would replace the user's own ones. */
function hasOwnInstructions(input: TurnInput): boolean {
  const home = input.agent.env.CODEX_HOME || process.env.CODEX_HOME || path.join(homedir(), '.codex')
  try {
    return /^\s*["']?developer_instructions["']?\s*=/m.test(readFileSync(path.join(home, 'config.toml'), 'utf8'))
  } catch {
    return false
  }
}

export const codex: Adapter = (input, sink) => {
  // Before the other options: -i takes every value up to the next one.
  const options = [...input.images.flatMap((i) => ['-i', i.path]), '--json', '--skip-git-repo-check', '-c', `sandbox_mode="${SANDBOX[input.permissionMode]}"`]
  const inPrompt = input.instructions !== '' && hasOwnInstructions(input)
  if (input.instructions && !inPrompt) options.push('-c', `developer_instructions=${JSON.stringify(input.instructions)}`)
  options.push(...input.mcpArgs)
  if (input.model) options.push('-m', input.model)
  if (input.effort) options.push('-c', `model_reasoning_effort="${input.effort}"`)
  const args = input.sessionId ? ['exec', 'resume', ...options, input.sessionId, '-'] : ['exec', ...options, '-']

  /** `error` lines are also used for "reconnecting…"; they only count if the turn does not complete. */
  let lastError = ''
  let completed = false

  const fail = (text: string) => {
    if (SESSION_GONE.test(text)) { sink.session(''); sink.fail(SESSION_GONE_TEXT) } else sink.fail(text)
  }

  const onItem = (item: Json, finished: boolean) => {
    if (item.type === 'agent_message' || item.type === 'reasoning') {
      if (typeof item.text === 'string' && item.text) {
        sink.upsert({ type: item.type === 'reasoning' ? 'reasoning' : 'text', id: String(item.id), text: item.text })
      }
    } else if (item.type === 'error') {
      const text = errorText(item.message)
      if (text && !/metadata|deprecated/i.test(text)) sink.upsert({ type: 'error', id: String(item.id), text })
    } else {
      const part = toolPart(item, finished)
      if (part) sink.upsert(part)
    }
  }

  const lines = jsonLines((line) => {
    switch (line.type) {
      case 'thread.started': if (typeof line.thread_id === 'string') sink.session(line.thread_id); break
      case 'item.started':
      case 'item.updated': if (line.item) onItem(line.item, false); break
      case 'item.completed': if (line.item) onItem(line.item, true); break
      case 'turn.completed':
        completed = true
        // Codex counts the whole session here.
        if (line.usage) sink.tokens({ input: Number(line.usage.input_tokens) || 0, output: Number(line.usage.output_tokens) || 0 })
        break
      case 'error': lastError = errorText(line.message); break
      case 'turn.failed': completed = true; fail(errorText(line.error?.message) || lastError || 'Codex could not finish this turn.'); break
    }
  })

  return {
    args,
    stdin: (input.prompt.trim() ? input.prompt : 'Look at the attached image.') + (inPrompt ? `\n\n(Note from Agent UI, not from the user: ${input.instructions})` : ''),
    onStdout: lines.push,
    onEnd(stderr) {
      lines.end()
      if (completed) return
      if (lastError) fail(lastError)
      else if (SESSION_GONE.test(stderr)) fail(stderr)
    },
  }
}
