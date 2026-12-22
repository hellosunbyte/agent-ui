import { readdir } from 'node:fs/promises'
import path from 'node:path'
import type { Agent, Part } from '../../shared/types.ts'
import {
  Transcript, capOutput, configDir, contentText, isMissing, makeTitle, mapLimit, parseLine,
  readLines, shellCommand, statSession, toTime, toolTitle,
} from './common.ts'
import type { Json, LoadedSession, SessionFile, SessionMeta } from './common.ts'

const codexHome = (agent: Agent) => configDir(agent.env.CODEX_HOME, '.codex')

/**
 * One session's files. Going back in a chat starts a new file, `rollout-<time>-<session>_<segment>`, which
 * continues an earlier one from a given point. Old files get compressed to .zst.
 */
export interface CodexSession { sessionId: string; first: SessionFile; latest: SessionFile }
interface RolloutName { path: string; sessionId: string; segment: string }

const ROLLOUT = /^rollout-.*?-([0-9a-f]{8}-[0-9a-f-]{27})(?:_([0-9a-f-]{36}))?\.jsonl(?:\.zst)?$/i

async function rollouts(agent: Agent): Promise<RolloutName[]> {
  const root = path.join(codexHome(agent), 'sessions')
  try {
    return (await readdir(root, { recursive: true })).flatMap((name) => {
      const match = path.basename(name).match(ROLLOUT)
      return match ? [{ path: path.join(root, name), sessionId: match[1], segment: match[2] ?? '' }] : []
    })
  } catch (error) {
    if (isMissing(error)) return []
    throw error
  }
}

export async function codexSessions(agent: Agent): Promise<CodexSession[]> {
  const sessions = new Map<string, CodexSession>()
  await mapLimit(await rollouts(agent), 32, async ({ path: file, sessionId, segment }) => {
    const info = await statSession(file, sessionId)
    if (!info) return
    const session = sessions.get(sessionId)
    if (!session) {
      sessions.set(sessionId, { sessionId, first: info, latest: info })
      return
    }
    if (!segment) session.first = info
    if (info.mtime > session.latest.mtime) session.latest = info
  })
  return [...sessions.values()]
}

export async function codexTitles(agent: Agent): Promise<Map<string, string>> {
  const titles = new Map<string, string>()
  try {
    for await (const line of readLines(path.join(codexHome(agent), 'session_index.jsonl'))) {
      const row = parseLine(line)
      if (row && typeof row.id === 'string' && typeof row.thread_name === 'string') titles.set(row.id, row.thread_name)
    }
  } catch { /* no index: titles come from the prompts */ }
  return titles
}

// ---- reading one line ----

const INJECTED = /^(?:# AGENTS\.md instructions|<(?:environment_context|user_instructions|INSTRUCTIONS|permissions|turn_aborted|skill|skills_instructions|user_shell_command|subagent_notification|collaboration_mode|apps_instructions|plugins_instructions|model_switch|personality_spec|recommended_plugins|goal_context|hook_prompt)\b)/i

/** Drops injected blocks and the preamble that the editor extension puts before the request. */
function promptText(content: unknown): string {
  const blocks = Array.isArray(content) ? content : [content]
  const typed = blocks.map((block) => contentText([block]).trim()).filter((text) => text && !INJECTED.test(text))
  const texts = typed.filter((text) => text !== '[Image]' && !/^<\/?image\b[^>]*>$/.test(text))
  const text = (texts.length ? texts : typed).join('\n\n')
  const request = text.match(/^# Context from my IDE setup:[\s\S]*?\n## My request for Codex:\s*/)
  return request ? text.slice(request[0].length).trim() : text
}

type Kind = 'user' | 'text' | 'reasoning' | 'tool'
interface Entry {
  kind: Kind
  /** The same content can be logged several ways; the highest rank present in a turn wins. */
  rank: number
  turn: number
  id: string
  time: number
  text: string
  tool?: { name: string; input: unknown; output: string; title?: string }
  dropped?: boolean
}
type Found = Pick<Entry, 'kind' | 'rank' | 'text'> & { id?: string }

function readMessage(type: string, payload: Json): Found | null {
  if (type === 'event_msg') {
    const item = payload.item
    if (payload.type === 'item_completed' && item) {
      if (item.type === 'UserMessage') return { kind: 'user', rank: 3, text: promptText(item.content), id: item.id }
      if (item.type === 'AgentMessage') return { kind: 'text', rank: 3, text: contentText(item.content), id: item.id }
      if (item.type === 'Reasoning') return { kind: 'reasoning', rank: 3, text: contentText(item.summary_text), id: item.id }
    }
    if (payload.type === 'user_message') return { kind: 'user', rank: 2, text: promptText(payload.message) || (payload.images?.length ? '[Image]' : '') }
    if (payload.type === 'agent_message') return { kind: 'text', rank: 2, text: String(payload.message ?? '') }
    if (payload.type === 'agent_reasoning') return { kind: 'reasoning', rank: 2, text: String(payload.text ?? '') }
  }
  if (type === 'response_item') {
    if (payload.type === 'message' && payload.role === 'user') return { kind: 'user', rank: 1, text: promptText(payload.content), id: payload.id }
    if (payload.type === 'message' && payload.role === 'assistant') return { kind: 'text', rank: 1, text: contentText(payload.content), id: payload.id }
    if (payload.type === 'reasoning') return { kind: 'reasoning', rank: 1, text: contentText(payload.summary), id: payload.id }
  }
  return null
}

/** The oldest files hold bare response items and a first line without a type. */
function unwrap(row: Json): { type: string; payload: Json } | null {
  if (row.payload && typeof row.payload === 'object') return { type: String(row.type), payload: row.payload }
  if (typeof row.type === 'string') return { type: 'response_item', payload: row }
  return typeof row.id === 'string' ? { type: 'session_meta', payload: row } : null
}

class Details {
  cwd = ''
  prompt = ''
  subagent = false
  private metaSeen = false

  add(type: string, payload: Json) {
    // Only the first one is this session's: a forked session also carries its parent's.
    if (type === 'session_meta' && !this.metaSeen) {
      this.metaSeen = true
      const { source, thread_source: threadSource } = payload
      this.subagent = threadSource === 'subagent' || threadSource === 'memory_consolidation'
        || (typeof source === 'string' ? source.startsWith('subagent') : !!source && typeof source === 'object' && 'subagent' in source)
    }
    if (!this.cwd && (type === 'session_meta' || type === 'turn_context') && typeof payload.cwd === 'string') this.cwd = payload.cwd
    if (!this.cwd && payload.type === 'message' && payload.role === 'user') {
      this.cwd = contentText(payload.content).match(/<environment_context>[\s\S]*?(?:<cwd>|Current working directory: )([^<\n]+)/)?.[1].trim() ?? ''
    }
  }
}

export async function codexMeta(file: SessionFile): Promise<SessionMeta | null> {
  const details = new Details()
  let fallback = ''
  /** True when there is nothing more to learn. */
  const add = (line: string): boolean => {
    const row = parseLine(line)
    const item = row && unwrap(row)
    if (!item) return false
    details.add(item.type, item.payload)
    if (details.subagent) return true
    const message = readMessage(item.type, item.payload)
    if (message?.kind === 'user' && message.text) {
      if (message.rank > 1) details.prompt = message.text
      else fallback ||= message.text
    }
    if (message?.kind === 'text' && fallback) details.prompt ||= fallback
    return details.prompt !== ''
  }
  // Streaming stops at the first prompt, so there is no need for a separate head read.
  for await (const line of readLines(file.path)) if (add(line)) break
  const prompt = details.prompt || fallback
  if (details.subagent || !prompt) return null
  return { sessionId: file.sessionId, title: makeTitle(prompt), cwd: details.cwd }
}

// ---- loading ----

function parseArguments(value: unknown): unknown {
  if (typeof value !== 'string') return value ?? {}
  try { return JSON.parse(value) } catch { return value }
}

function outputText(output: unknown): string {
  if (typeof output === 'string') {
    // Older shell results are JSON: {"output": "...", "metadata": {...}}
    const inner = output.startsWith('{"') ? parseLine(output) : null
    return typeof inner?.output === 'string' ? inner.output : output
  }
  if (Array.isArray(output)) return contentText(output)
  if (output && typeof output === 'object') {
    const fields = output as Json
    const nested = fields.Ok ?? fields.Err ?? fields
    return contentText(nested.content ?? nested) || JSON.stringify(nested)
  }
  return ''
}

const IGNORED_ITEMS = new Set(['UserMessage', 'AgentMessage', 'Reasoning', 'ContextCompaction', 'HookPrompt', 'SubAgentActivity'])
const isWebSearch = (item: Json) => item.type === 'WebSearch' || item.kind === 'web.search'

function itemTool(item: Json): Entry['tool'] {
  if (item.type === 'CommandExecution') {
    const command = shellCommand(item.command)
    return { name: 'shell', input: { command, cwd: item.cwd }, output: String(item.aggregated_output ?? '') }
  }
  if (item.type === 'McpToolCall') {
    return { name: [item.server, item.tool].filter(Boolean).join('.'), input: item.arguments ?? {}, output: outputText(item.error ?? item.result) }
  }
  if (item.type === 'FileChange') {
    const paths = Array.isArray(item.changes) ? item.changes.map((change: Json) => change?.path) : Object.keys(item.changes ?? {})
    return { name: 'apply_patch', input: { changes: item.changes }, output: String(item.stdout || item.stderr || ''), title: paths.filter(Boolean).join(', ') }
  }
  const { type, kind, id: _id, status: _status, results, ...input } = item
  return { name: isWebSearch(item) ? 'web_search' : String(kind ?? item.tool ?? type), input, output: results ? JSON.stringify(results, null, 2) : '' }
}

/** Every row of a session, starting with the part it inherits from earlier files. */
async function* sessionRows(file: string, names: RolloutName[], end = Infinity, visited = new Set<string>()): AsyncGenerator<Json> {
  visited.add(file)
  let first = true
  for await (const line of readLines(file)) {
    const row = line ? parseLine(line) : null
    if (!row) continue
    if (typeof row.ordinal === 'number' && row.ordinal >= end) return
    const base = first && row.type === 'session_meta' ? row.payload?.history_base : null
    first = false
    yield row
    if (!base) continue
    const parent = names.find((name) => (name.segment || name.sessionId) === base.thread_id && !visited.has(name.path))
    if (parent) yield* sessionRows(parent.path, names, Math.min(end, base.end_ordinal_exclusive ?? Infinity), visited)
  }
}

export async function loadCodex(agent: Agent, sessionId: string): Promise<LoadedSession | null> {
  const names = await rollouts(agent)
  const own = await Promise.all(names.filter((name) => name.sessionId === sessionId).map((name) => statSession(name.path, sessionId)))
  const file = own.filter((info) => info !== null).sort((a, b) => b.mtime - a.mtime)[0]
  if (!file) return null
  const details = new Details()
  let entries: Entry[] = []
  const calls = new Map<string, Entry>()
  const running = new Set<Entry>()
  let turn = 0
  let line = 0

  for await (const row of sessionRows(file.path, names)) {
    line++
    const item = unwrap(row)
    if (!item) continue
    const { type, payload } = item
    details.add(type, payload)
    const time = toTime(row.timestamp, file.mtime)
    const push = (entry: Omit<Entry, 'turn' | 'time'>) => {
      const added: Entry = { ...entry, turn, time }
      entries.push(added)
      return added
    }

    if (type === 'event_msg' && (payload.type === 'task_started' || payload.type === 'turn_started')) turn++
    if (type === 'event_msg' && payload.type === 'thread_rolled_back') {
      entries = rollBack(entries, Number(payload.num_turns) || 0)
      turn++
      continue
    }

    const message = readMessage(type, payload)
    if (message) {
      if (message.text.trim()) push({ ...message, id: `${message.id ?? 'line'}:${line}` })
      continue
    }

    if (type === 'event_msg' && payload.type === 'item_completed' && payload.item?.type && !IGNORED_ITEMS.has(payload.item.type)) {
      const id = String(payload.item.id ?? `line:${line}`)
      // The same action is also logged as the model's call: by the same id, or as an `exec` script that ran it.
      const call = calls.get(id)
      if (call) call.dropped = true
      else for (const open of running) if (open.tool?.name === 'exec') open.dropped = true
      push({ kind: 'tool', rank: 3, id: `${id}:${line}`, text: '', tool: itemTool(payload.item) })
      continue
    }
    if (type !== 'response_item') continue

    const callId = String(payload.call_id ?? payload.id ?? `line:${line}`)
    if (/_call_output$/.test(payload.type)) {
      const call = calls.get(callId)
      if (call?.tool) {
        call.tool.output = outputText(payload.output)
        running.delete(call)
      }
    } else if (/_call$/.test(payload.type)) {
      const input = payload.type === 'function_call' ? parseArguments(payload.arguments) : payload.input ?? payload.action ?? {}
      const name = String(payload.name ?? payload.type.replace(/_call$/, ''))
      const call = push({ kind: 'tool', rank: 1, id: `${callId}:${line}`, text: '', tool: { name, input, output: '' } })
      calls.set(callId, call)
      running.add(call)
    }
  }

  const best = new Map<string, number>()
  const searched = new Set(entries.filter((entry) => entry.rank === 3 && entry.tool?.name === 'web_search').map((entry) => entry.turn))
  // Raw user messages include injected context, so they count only in files that log prompts no other way.
  if (entries.some((entry) => entry.kind === 'user' && entry.rank > 1)) entries = entries.filter((entry) => entry.kind !== 'user' || entry.rank > 1)
  for (const { kind, turn: at, rank } of entries) best.set(kind + at, Math.max(best.get(kind + at) ?? 0, rank))
  const transcript = new Transcript()
  for (const entry of entries) {
    if (entry.dropped || (entry.kind !== 'tool' && entry.rank !== best.get(entry.kind + entry.turn))) continue
    if (entry.rank === 1 && entry.tool?.name === 'web_search' && searched.has(entry.turn)) continue
    if (entry.kind === 'user') {
      details.prompt ||= entry.text
      transcript.user(entry.id, entry.text, entry.time)
      continue
    }
    const { id, text, tool } = entry
    const part: Part = tool
      ? { type: 'tool', id, name: tool.name, title: tool.title || toolTitle(tool.name, tool.input), input: tool.input, output: capOutput(tool.output), status: 'done' }
      : { type: entry.kind as 'text' | 'reasoning', id, text }
    transcript.assistant(id, part, entry.time)
  }
  if (!transcript.messages.length) return null
  const indexTitle = (await codexTitles(agent)).get(sessionId)
  return {
    title: makeTitle(indexTitle || details.prompt) || 'Untitled', cwd: details.cwd,
    updatedAt: file.mtime, messages: transcript.messages,
  }
}

/** Removes the last `count` user turns, the way Codex does when the user goes back. */
function rollBack(entries: Entry[], count: number): Entry[] {
  // The same prompt is logged by several sources, so count prompts by the best source of each turn.
  const prompts: number[] = []
  const best = new Map<number, number>()
  for (const { kind, turn, rank } of entries) if (kind === 'user') best.set(turn, Math.max(best.get(turn) ?? 0, rank))
  entries.forEach((entry, i) => { if (entry.kind === 'user' && entry.rank === best.get(entry.turn)) prompts.push(i) })
  if (count <= 0 || !prompts.length) return entries
  const first = prompts[Math.max(0, prompts.length - count)]
  // Also drop the other copies of that prompt, logged just before it.
  let cut = first
  while (cut > 0 && entries[cut - 1].kind === 'user' && entries[cut - 1].turn === entries[first].turn && entries[cut - 1].rank !== entries[first].rank) cut--
  return entries.slice(0, cut)
}
