import type { Conversation, Message, ServerEvent } from '../../shared/types.ts'

function updateMessage(c: Conversation, id: string, change: (m: Message) => Message): Conversation {
  // Search from the end: nearly every event concerns the newest message.
  const i = c.messages.findLastIndex((m) => m.id === id)
  if (i < 0) return c
  const next = change(c.messages[i])
  return next === c.messages[i] ? c : { ...c, messages: c.messages.with(i, next) }
}

/** Pure. Untouched messages and parts keep their identity, so memoized components can skip them. */
export function reduce(c: Conversation | null, e: ServerEvent): Conversation | null {
  if (e.type === 'snapshot') return e.conversation
  if (!c) return c
  switch (e.type) {
    case 'message.added': {
      const i = c.messages.findIndex((m) => m.id === e.message.id)
      return { ...c, messages: i < 0 ? [...c.messages, e.message] : c.messages.with(i, e.message) }
    }
    case 'part.upsert':
      return updateMessage(c, e.messageId, (m) => {
        const i = m.parts.findIndex((p) => p.id === e.part.id)
        return { ...m, parts: i < 0 ? [...m.parts, e.part] : m.parts.with(i, e.part) }
      })
    case 'part.delta':
      return updateMessage(c, e.messageId, (m) => {
        const i = m.parts.findIndex((p) => p.id === e.partId)
        const part = m.parts[i]
        if (!part || (part.type !== 'text' && part.type !== 'reasoning')) return m
        return { ...m, parts: m.parts.with(i, { ...part, text: part.text + e.text }) }
      })
    case 'message.status':
      return updateMessage(c, e.messageId, (m) => (m.status === e.status ? m : { ...m, status: e.status }))
    case 'conversation.updated':
      return e.summary.id === c.id ? { ...c, ...e.summary, messages: c.messages } : c
    default:
      return c
  }
}

/** Joins neighbouring deltas of the same part, so a frame's worth of tokens is one update. */
export function coalesce(events: ServerEvent[]): ServerEvent[] {
  const out: ServerEvent[] = []
  for (const e of events) {
    const last = out.at(-1)
    if (e.type === 'part.delta' && last?.type === 'part.delta' && last.partId === e.partId && last.messageId === e.messageId) {
      out[out.length - 1] = { ...last, text: last.text + e.text }
    } else out.push(e)
  }
  return out
}
