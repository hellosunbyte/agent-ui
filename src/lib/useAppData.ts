import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import type { Agent, ConversationSummary } from '../../shared/types.ts'
import { api, isUnreachable } from './api.ts'
import { toastError } from './toast.ts'

/** Agents and the conversation list, kept fresh; null while loading. */
export function useAppData() {
  const [agents, setAgents] = useState<Agent[] | null>(null)
  const [conversations, setConversations] = useState<ConversationSummary[] | null>(null)
  const [online, setOnline] = useState(true)
  const latest = useRef(0)
  const loaded = useRef(false)

  const failed = useCallback((e: unknown) => (isUnreachable(e) ? setOnline(false) : toastError(e)), [])

  const refreshAgents = useCallback(async () => {
    try {
      setAgents(await api.agents())
    } catch (e) {
      failed(e)
    }
  }, [failed])

  const refresh = useCallback(async () => {
    const n = ++latest.current
    try {
      const list = await api.conversations()
      if (n === latest.current || !loaded.current) {
        loaded.current = true
        setConversations(list)
      }
      setOnline(true)
    } catch (e) {
      failed(e)
    }
  }, [failed])

  const upsert = useCallback((s: ConversationSummary) => {
    latest.current++ // an answer already on its way is older than this
    setConversations((list) => list && [s, ...list.filter((c) => c.id !== s.id)].sort((a, b) => b.updatedAt - a.updatedAt))
  }, [])

  const drop = useCallback((id: string) => {
    latest.current++
    setConversations((list) => list && list.filter((c) => c.id !== id))
  }, [])

  const anyRunning = conversations?.some((c) => c.running) ?? false
  const incomplete = agents === null || conversations === null
  useEffect(() => {
    if (online && !incomplete && !anyRunning) return
    const load = () => {
      void refresh()
      if (agents === null) void refreshAgents()
    }
    if (incomplete && online) load()
    const t = setInterval(load, online && !incomplete ? 4000 : 2000)
    return () => clearInterval(t)
  }, [online, anyRunning, incomplete, agents === null, refresh, refreshAgents])

  useEffect(() => {
    const onFocus = () => void refresh()
    addEventListener('focus', onFocus)
    return () => removeEventListener('focus', onFocus)
  }, [refresh])

  return { agents, conversations, online, setOnline, refresh, refreshAgents, upsert, drop }
}

export type AppData = ReturnType<typeof useAppData>
export const AppContext = createContext<AppData | null>(null)
export function useApp(): AppData {
  const app = useContext(AppContext)
  if (!app) throw new Error('AppContext is missing')
  return app
}
