import type { PermissionPart, Question, ToolPart } from '../../shared/types.ts'
import type { Adapter } from './types.ts'
import { capOutput, contentText, jsonLines, toolTitle } from './util.ts'
import type { Json } from './util.ts'

const MODES = { ask: 'manual', 'auto-edit': 'acceptEdits', auto: 'auto', plan: 'plan', full: 'bypassPermissions' } as const
const SESSION_GONE = /No conversation found with session ID/i
export const SESSION_GONE_TEXT =
  'The CLI no longer has this session. Send your message again to start a fresh one: it will not remember the messages above.'

interface Block { kind: 'text' | 'reasoning' | 'tool'; id: string; json: string; matched: boolean }

/** Only rules and folders may be made permanent; a suggested mode change would silently widen everything. */
function lastingSuggestions(request: Json): Json[] {
  const all: unknown = request.permission_suggestions
  return Array.isArray(all) ? all.filter((s) => s?.type === 'addRules' || s?.type === 'addDirectories') : []
}

function parseQuestions(input: Json): Question[] | undefined {
  if (!Array.isArray(input.questions)) return undefined
  const questions = input.questions.filter((q: any) => typeof q?.question === 'string').map((q: any): Question => ({
    question: q.question,
    ...(typeof q.header === 'string' && { header: q.header }),
    ...(q.multiSelect === true && { multiSelect: true }),
    options: (Array.isArray(q.options) ? q.options : []).filter((o: any) => typeof o?.label === 'string').map((o: any) => ({
      label: o.label, ...(typeof o.description === 'string' && { description: o.description }),
    })),
  }))
  return questions.length ? questions : undefined
}

export const claude: Adapter = (input, sink) => {
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--include-partial-messages', '--verbose',
    '--permission-prompt-tool', 'stdio', '--permission-mode', MODES[input.permissionMode]]
  for (const dir of input.readDirs) args.push('--add-dir', dir) // may be read without asking
  if (input.instructions) args.push('--append-system-prompt', input.instructions)
  args.push(...input.mcpArgs)
  if (input.model) args.push('--model', input.model)
  if (input.effort) args.push('--effort', input.effort)
  if (input.sessionFile) args.push('--resume', input.sessionFile, '--fork-session')
  else if (input.sessionId) args.push('--resume', input.sessionId)

  let counter = 0
  let messageId = ''
  let blocks = new Map<number, Block>()
  /** Blocks that arrived as deltas, per API message, to recognise their repeat in the full message. */
  const streamed = new Map<string, Block[]>()
  let sawText = false
  let apiError = ''
  let sawResult = false
  const requests = new Map<string, Json>()

  const append = (block: Block, text: unknown) => {
    if (typeof text !== 'string' || !text || block.kind === 'tool') return
    if (block.kind === 'text') sawText = true
    sink.delta(block.kind, block.id, text)
  }

  const tool = (id: string, name: string, toolInput: unknown) => {
    const existing = sink.get(id)
    if (existing?.type === 'tool') sink.upsert({ ...existing, input: toolInput, title: toolTitle(name, toolInput) })
    else sink.upsert({ type: 'tool', id, name, title: toolTitle(name, toolInput), input: toolInput, output: '', status: 'running' })
  }

  const streamEvent = (event: Json) => {
    if (event.type === 'message_start') {
      messageId = event.message?.id ?? `m${++counter}`
      blocks = new Map()
      streamed.set(messageId, [])
    } else if (event.type === 'content_block_start') {
      const b = event.content_block ?? {}
      const kind = b.type === 'text' ? 'text' : b.type === 'thinking' ? 'reasoning' : String(b.type).endsWith('tool_use') ? 'tool' : null
      if (!kind) return
      const block: Block = { kind, id: kind === 'tool' ? String(b.id) : `p${++counter}`, json: '', matched: false }
      blocks.set(event.index, block)
      const list = streamed.get(messageId)
      if (list) list.push(block)
      else streamed.set(messageId, [block])
      if (kind === 'tool') tool(block.id, String(b.name), b.input ?? {})
      else append(block, b.text || b.thinking)
    } else if (event.type === 'content_block_delta') {
      const block = blocks.get(event.index)
      const d = event.delta ?? {}
      if (!block) return
      if (d.type === 'text_delta') append(block, d.text)
      else if (d.type === 'thinking_delta') append(block, d.thinking)
      else if (d.type === 'input_json_delta') block.json += d.partial_json ?? ''
    } else if (event.type === 'content_block_stop') {
      const block = blocks.get(event.index)
      if (block?.kind !== 'tool' || !block.json || block.matched) return
      const part = sink.get(block.id)
      try { if (part?.type === 'tool') tool(block.id, part.name, JSON.parse(block.json)) } catch {}
    }
  }

  const fullMessage = (line: Json) => {
    const message = line.message ?? {}
    // The CLI's own "message" about a failed request; the result line repeats it as the error.
    if (line.error) { apiError = contentText(message.content) || String(line.error); return }
    if (!Array.isArray(message.content)) return
    const known = streamed.get(message.id) ?? []
    for (const b of message.content) {
      if (typeof b?.type !== 'string') continue
      if (b.type.endsWith('tool_use')) {
        const block = known.find((k) => k.id === b.id)
        if (block) block.matched = true
        tool(String(b.id), String(b.name), b.input)
        continue
      }
      const kind = b.type === 'text' ? 'text' : b.type === 'thinking' ? 'reasoning' : null
      const text: unknown = kind === 'text' ? b.text : b.thinking
      if (!kind || typeof text !== 'string') continue
      const block = known.find((k) => k.kind === kind && !k.matched)
      if (block) block.matched = true
      if (!text) continue
      if (kind === 'text') sawText = true
      const id = block?.id ?? `p${++counter}`
      const existing = sink.get(id)
      if (!existing || !('text' in existing) || existing.text !== text) sink.upsert({ type: kind, id, text })
    }
  }

  const toolResults = (line: Json) => {
    const content = line.message?.content
    if (!Array.isArray(content)) return
    for (const b of content) {
      if (b?.type !== 'tool_result') continue
      const part = sink.get(String(b.tool_use_id))
      if (part?.type !== 'tool') continue
      const next: ToolPart = { ...part, output: capOutput(contentText(b.content)), status: b.is_error ? 'error' : 'done' }
      sink.upsert(next)
    }
  }

  const controlRequest = (line: Json) => {
    const id = String(line.request_id)
    const request: Json = line.request ?? {}
    if (request.subtype !== 'can_use_tool') {
      sink.send({ type: 'control_response', response: { subtype: 'error', request_id: id, error: `Agent UI does not support "${request.subtype}"` } })
      return
    }
    const toolInput: Json = request.input ?? {}
    const toolName = String(request.tool_name)
    const questions = toolName === 'AskUserQuestion' ? parseQuestions(toolInput) : undefined
    requests.set(id, request)
    sink.upsert({
      type: 'permission', id, toolName, input: toolInput,
      title: questions ? questions[0].question : toolTitle(request.display_name || toolName, toolInput),
      ...(questions && { questions }),
      canAlways: !questions && lastingSuggestions(request).length > 0,
      status: 'pending',
    })
  }

  const result = (line: Json) => {
    sawResult = true
    // `usage` covers this turn only; `modelUsage` the whole session, terminal turns and subagents included.
    const models = Object.values(line.modelUsage ?? {}) as Json[]
    const sum = (...keys: string[]) => models.reduce((n, m) => keys.reduce((k, key) => k + (Number(m?.[key]) || 0), n), 0)
    if (models.length) sink.tokens({ input: sum('inputTokens', 'cacheReadInputTokens', 'cacheCreationInputTokens'), output: sum('outputTokens') })
    if (line.is_error || String(line.subtype).startsWith('error')) {
      const errors = Array.isArray(line.errors) ? line.errors.map(String).join('\n') : ''
      const text = (typeof line.result === 'string' && line.result) || errors || apiError
      if (SESSION_GONE.test(text)) { sink.session(''); sink.fail(SESSION_GONE_TEXT) }
      else sink.fail(text || (line.subtype === 'error_max_turns' ? 'Claude reached its limit of steps for one reply.' : 'Claude reported an error without details.'))
    } else if (!sawText && typeof line.result === 'string' && line.result.trim()) {
      sink.upsert({ type: 'text', id: `p${++counter}`, text: line.result }) // e.g. the output of a slash command
      sawText = true
    }
    sink.endInput()
  }

  const lines = jsonLines((line) => {
    if (line.type === 'control_request') return controlRequest(line)
    if (line.type === 'control_cancel_request') {
      const part = sink.get(String(line.request_id))
      if (part?.type === 'permission' && part.status === 'pending') sink.upsert({ ...part, status: 'expired' })
      return
    }
    if (line.parent_tool_use_id) return // a subagent's own conversation
    switch (line.type) {
      case 'system': if (line.subtype === 'init' && typeof line.session_id === 'string') sink.session(line.session_id); break
      case 'stream_event': if (line.event) streamEvent(line.event); break
      case 'assistant': fullMessage(line); break
      case 'user': toolResults(line); break
      case 'result': result(line); break
    }
  })

  return {
    args,
    stdin: [
      { type: 'control_request', request_id: 'init-1', request: { subtype: 'initialize' } },
      { type: 'user', message: { role: 'user', content: !input.images.length ? input.prompt : [
        ...input.images.map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.mediaType, data: i.base64 } })),
        ...(input.prompt.trim() ? [{ type: 'text', text: input.prompt }] : []),
      ] } },
    ].map((l) => `${JSON.stringify(l)}\n`).join(''),
    interactive: true,
    onStdout: lines.push,
    onEnd(stderr) {
      lines.end()
      if (sawResult) return
      if (SESSION_GONE.test(stderr)) { sink.session(''); sink.fail(SESSION_GONE_TEXT) }
      else if (apiError) sink.fail(apiError)
    },
    reply(part: PermissionPart, { decision, answers }) {
      const request = requests.get(part.id)
      if (!request) return false
      const response = decision === 'deny'
        ? { behavior: 'deny', message: part.questions ? 'The user chose not to answer.' : 'The user denied this action.' }
        : {
            behavior: 'allow',
            updatedInput: part.questions ? { ...request.input, answers: answers ?? {} } : request.input ?? {},
            ...(decision === 'always' && { updatedPermissions: lastingSuggestions(request) }),
          }
      return sink.send({ type: 'control_response', response: { subtype: 'success', request_id: part.id, response } })
    },
  }
}
