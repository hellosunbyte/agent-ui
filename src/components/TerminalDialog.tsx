import { Search } from 'lucide-react'
import { useEffect, useMemo, useState, type KeyboardEvent } from 'react'
import type { TerminalSession } from '../../shared/types.ts'
import { api, errorText } from '../lib/api.ts'
import { timeAgo } from '../lib/dates.ts'
import { toastError } from '../lib/toast.ts'
import { useApp } from '../lib/useAppData.ts'
import { openChat, shortPath } from '../lib/util.ts'
import { AgentBadge } from './AgentBadge.tsx'
import { Dialog } from './Dialog.tsx'

export function TerminalDialog({ onClose }: { onClose: () => void }) {
  const { agents, refresh } = useApp()
  const tabs = useMemo(() => (agents ?? []).filter((a) => a.hasHistory && !a.hidden), [agents])
  const [picked, setPicked] = useState('')
  const agentId = picked || (tabs.find((a) => a.available) ?? tabs[0])?.id || ''
  const [lists, setLists] = useState<Record<string, TerminalSession[] | string>>({}) // a string is an error
  const [query, setQuery] = useState('')
  const [importing, setImporting] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!agentId) return
    let gone = false
    api.terminalSessions(agentId).then(
      (l) => { if (!gone) setLists((all) => ({ ...all, [agentId]: l })) },
      (e) => { if (!gone) setLists((all) => ({ ...all, [agentId]: errorText(e) })) },
    )
    return () => { gone = true }
  }, [agentId, attempt])

  const list = lists[agentId]
  const shown = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    return Array.isArray(list) ? list.filter((s) => words.every((w) => `${s.title} ${s.cwd}`.toLowerCase().includes(w))) : []
  }, [list, query])

  const open = async (s: TerminalSession) => {
    if (importing) return
    setImporting(s.sessionId)
    try {
      const id = s.conversationId ?? (await api.importSession(s.agentId, s.sessionId)).id
      void refresh()
      onClose()
      openChat(id)
    } catch (e) {
      toastError(e)
      setImporting('')
    }
  }
  const onTabKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    if (!step) return
    const next = tabs[(tabs.findIndex((t) => t.id === agentId) + step + tabs.length) % tabs.length]
    setPicked(next.id)
    e.currentTarget.querySelector<HTMLElement>(`[data-id="${CSS.escape(next.id)}"]`)?.focus()
  }

  return (
    <Dialog title="Continue from terminal" onClose={onClose} className="tall">
      <p className="hint dialog-intro">Pick a conversation you had in the terminal and carry on with it here.</p>
      {tabs.length > 1 && (
        <div className="tabs" role="tablist" aria-label="Agents" onKeyDown={onTabKey}>
          {tabs.map((a) => (
            <button key={a.id} role="tab" data-id={a.id} aria-selected={a.id === agentId} tabIndex={a.id === agentId ? 0 : -1} onClick={() => setPicked(a.id)}>
              <AgentBadge id={a.id} size={18} /> {a.name}
            </button>
          ))}
        </div>
      )}
      <div className="search boxed">
        <Search size={16} aria-hidden="true" />
        <input data-autofocus type="text" value={query} placeholder="Search by title or folder" aria-label="Search terminal conversations" onChange={(e) => setQuery(e.target.value)} />
      </div>
      <ul className="plain-list sessions" aria-busy={agentId !== '' && list === undefined}>
        {agents && !tabs.length && <li className="hint">None of your agents keeps conversations that can be continued here.</li>}
        {agentId && list === undefined && Array.from({ length: 7 }, (_, i) => <li key={i} className="skeleton session" />)}
        {typeof list === 'string' && (
          <li className="notice"><p>{list}</p>
            <button className="btn" onClick={() => { setLists(({ [agentId]: _, ...others }) => others); setAttempt((n) => n + 1) }}>Try again</button></li>
        )}
        {Array.isArray(list) && !shown.length && <li className="hint">{list.length ? 'Nothing matches your search.' : 'No terminal conversations yet for this agent.'}</li>}
        {shown.map((s) => (
          <li key={s.sessionId} className="session-item">
            <button className="list-btn session" disabled={importing !== ''} onClick={() => open(s)}>
              <span className="session-text">
                <span className="ellipsis">{s.title || 'Untitled'}</span>
                <small className="ellipsis" title={s.cwd}>{shortPath(s.cwd)}</small>
              </span>
              {importing === s.sessionId ? <span className="spinner" /> : <small>{s.conversationId ? 'Already here · ' : ''}{timeAgo(s.updatedAt)}</small>}
            </button>
          </li>
        ))}
      </ul>
    </Dialog>
  )
}
