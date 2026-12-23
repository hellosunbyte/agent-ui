import { Bot, Monitor, Moon, PanelLeft, Plug, Search, Settings, SquarePen, SquareTerminal, Sun, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState, type RefObject } from 'react'
import type { ConversationSummary } from '../../shared/types.ts'
import { api } from '../lib/api.ts'
import { groupByDate } from '../lib/dates.ts'
import { applyTheme, currentTheme, draftKey, storage, type Theme } from '../lib/storage.ts'
import { toastError } from '../lib/toast.ts'
import { useApp } from '../lib/useAppData.ts'
import { isMac, isNarrow, openNewChat } from '../lib/util.ts'
import { ConversationRow } from './ConversationRow.tsx'
import { Menu } from './Menu.tsx'

const THEMES: { id: Theme; label: string; Icon: typeof Sun }[] = [
  { id: 'system', label: 'Same as computer', Icon: Monitor },
  { id: 'light', label: 'Light', Icon: Sun },
  { id: 'dark', label: 'Dark', Icon: Moon },
]

function ThemeMenu() {
  const [theme, setTheme] = useState(currentTheme)
  const { Icon } = THEMES.find((t) => t.id === theme)!
  return (
    <Menu
      label="Theme" side="top" className="side-btn" trigger={<><Icon size={18} /> <span>Theme</span></>}
      items={THEMES.map((t) => ({
        id: t.id, label: t.label, icon: <t.Icon size={16} />, checked: t.id === theme,
        onSelect: () => { applyTheme(t.id); setTheme(t.id) },
      }))}
    />
  )
}

export function Sidebar({ open, currentId, searchRef, onClose, onNewChat, onOpen, onAgents, onMcp, onTerminal, onSettings }: {
  open: boolean; currentId: string; searchRef: RefObject<HTMLInputElement | null>
  onClose: () => void; onNewChat: () => void; onOpen: () => void; onAgents: () => void; onMcp: () => void; onTerminal: () => void; onSettings: () => void
}) {
  const { conversations, upsert, drop } = useApp()
  const [query, setQuery] = useState('')
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000) // so that "Today" becomes "Yesterday"
    return () => clearInterval(t)
  }, [])

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase()
    return groupByDate((conversations ?? []).filter((c) => c.title.toLowerCase().includes(q)), now)
  }, [conversations, query, now])

  const rename = useCallback(async (c: ConversationSummary, title: string) => {
    try {
      upsert(await api.patch(c.id, { title }))
    } catch (e) {
      toastError(e)
    }
  }, [upsert])
  const remove = useCallback(async (id: string) => {
    try {
      await api.remove(id)
      storage.set(draftKey(id), '')
      drop(id)
      if (id === currentId) openNewChat()
    } catch (e) {
      toastError(e)
    }
  }, [drop, currentId])

  return (
    <aside className="sidebar" inert={!open} aria-label="Chats" onKeyDown={(e) => { if (e.key === 'Escape' && isNarrow()) onClose() }}>
      <div className="side-top">
        <strong className="brand">Agent UI</strong>
        <button className="icon-btn" aria-label="Hide sidebar" title="Hide sidebar" onClick={onClose}><PanelLeft size={20} /></button>
      </div>
      <button className="side-btn" onClick={onNewChat} title={isMac ? 'New chat (⇧⌘O)' : 'New chat (Ctrl+Shift+O)'}>
        <SquarePen size={18} /> <span>New chat</span>
      </button>
      <button className="side-btn" onClick={onTerminal}><SquareTerminal size={18} /> <span>Continue from terminal</span></button>
      <button className="side-btn" onClick={onMcp}><Plug size={18} /> <span>MCP servers</span></button>
      <div className="search">
        <Search size={16} aria-hidden="true" />
        <input
          ref={searchRef} type="text" placeholder="Search chats" aria-label="Search chats" value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Escape' && query) { e.stopPropagation(); setQuery('') } }}
        />
        {query
          ? <button className="icon-btn small" aria-label="Clear search" onClick={() => { setQuery(''); searchRef.current?.focus() }}><X size={14} /></button>
          : <kbd>{isMac ? '⌘K' : 'Ctrl K'}</kbd>}
      </div>
      <nav className="chat-list" aria-label="Your chats">
        {conversations === null && Array.from({ length: 6 }, (_, i) => <div key={i} className="skeleton row" style={{ width: `${90 - ((i * 17) % 40)}%` }} />)}
        {conversations?.length === 0 && <p className="hint">Your chats will show up here.</p>}
        {conversations && conversations.length > 0 && groups.length === 0 && <p className="hint">No chat has “{query.trim()}” in its title.</p>}
        {groups.map((g) => (
          <section key={g.label}>
            <h3>{g.label}</h3>
            <ul>
              {g.items.map((c) => (
                <ConversationRow key={c.id} conversation={c} active={c.id === currentId} onOpen={onOpen} onRename={rename} onDelete={remove} />
              ))}
            </ul>
          </section>
        ))}
      </nav>
      <div className="side-bottom">
        <button className="side-btn" onClick={onAgents}><Bot size={18} /> <span>Agents</span></button>
        <ThemeMenu />
        <button className="side-btn" onClick={onSettings}><Settings size={18} /> <span>Settings</span></button>
      </div>
    </aside>
  )
}
