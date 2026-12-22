import { useCallback, useEffect, useState } from 'react'
import type { Conversation, ConversationSummary, ServerEvent } from '../../shared/types.ts'
import { api, ApiError } from './api.ts'
import { coalesce, reduce } from './reduce.ts'

interface State { conversation: Conversation | null; missing: boolean }

const summaryOf = ({ messages: _, ...summary }: Conversation): ConversationSummary => summary

/** Live view of one conversation. Mount it per conversation (key={id}). Both callbacks must be stable. */
export function useConversation(id: string, onSummary: (s: ConversationSummary) => void, onOnline: (ok: boolean) => void) {
  const [state, setState] = useState<State>({ conversation: null, missing: false })

  useEffect(() => {
    let closed = false
    let source: EventSource
    let queue: ServerEvent[] = []
    let frame = 0
    let timer = 0
    let retry = 0

    const flush = () => {
      cancelAnimationFrame(frame)
      clearTimeout(timer)
      frame = timer = 0
      const batch = coalesce(queue)
      queue = []
      if (!closed) setState((s) => ({ conversation: batch.reduce(reduce, s.conversation), missing: false }))
    }

    const connect = () => {
      source = new EventSource(api.eventsUrl(id))
      source.onmessage = (e) => {
        if (closed) return
        const event = JSON.parse(e.data) as ServerEvent
        queue.push(event)
        if (event.type === 'snapshot') {
          onOnline(true)
          onSummary(summaryOf(event.conversation))
        } else if (event.type === 'conversation.updated') onSummary(event.summary)
        if (!frame) {
          frame = requestAnimationFrame(flush)
          timer = window.setTimeout(flush, 250) // frames don't run in background tabs
        }
      }
      source.onerror = async () => {
        if (closed) return
        const gaveUp = source.readyState === EventSource.CLOSED
        source.close() // reconnect ourselves: browsers give up on some errors and are slow on others
        try {
          await api.conversation(id)
        } catch (e) {
          if (closed) return
          if (e instanceof ApiError && e.status === 404) return setState({ conversation: null, missing: true })
          if (e instanceof ApiError && e.status === 0) onOnline(false)
        }
        if (!closed) retry = window.setTimeout(connect, gaveUp ? 2000 : 1000)
      }
    }
    connect()

    return () => {
      closed = true
      source.close()
      cancelAnimationFrame(frame)
      clearTimeout(timer)
      clearTimeout(retry)
    }
  }, [id, onSummary, onOnline])

  const applySummary = useCallback((summary: ConversationSummary) => {
    setState((s) => ({ ...s, conversation: reduce(s.conversation, { type: 'conversation.updated', summary }) }))
    onSummary(summary)
  }, [onSummary])

  return { ...state, applySummary }
}
