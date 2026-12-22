import { Ellipsis, Pencil, Trash2 } from 'lucide-react'
import { memo, useState } from 'react'
import type { ConversationSummary } from '../../shared/types.ts'
import { AgentBadge } from './AgentBadge.tsx'
import { Menu } from './Menu.tsx'

export const ConversationRow = memo(function ConversationRow({ conversation: c, active, onOpen, onRename, onDelete }: {
  conversation: ConversationSummary; active: boolean; onOpen: () => void
  onRename: (c: ConversationSummary, title: string) => void; onDelete: (id: string) => void
}) {
  const [mode, setMode] = useState<'' | 'rename' | 'delete'>('')
  const title = c.title || 'New chat'

  if (mode === 'rename') {
    const save = (value: string) => {
      setMode('')
      if (value.trim() && value.trim() !== c.title) onRename(c, value.trim())
    }
    return (
      <li className="chat-row editing">
        <input
          autoFocus defaultValue={c.title} aria-label="Chat name" onFocus={(e) => e.target.select()}
          onBlur={(e) => save(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur()
            if (e.key === 'Escape') {
              e.stopPropagation()
              e.currentTarget.value = c.title // so that the blur that follows changes nothing
              setMode('')
            }
          }}
        />
      </li>
    )
  }
  if (mode === 'delete') {
    return (
      <li className="chat-row confirm" role="group" aria-label={`Delete “${title}”?`} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setMode('') } }}>
        <span>Delete this chat?</span>
        <button className="btn danger small" onClick={() => onDelete(c.id)}>Delete</button>
        <button className="btn small" autoFocus onClick={() => setMode('')}>Keep</button>
      </li>
    )
  }
  return (
    <li className={`chat-row ${active ? 'active' : ''}`}>
      <a href={`#/c/${encodeURIComponent(c.id)}`} title={title} aria-current={active ? 'page' : undefined} onClick={onOpen}>
        <AgentBadge id={c.agentId} size={18} />
        <span className="ellipsis">{title}</span>
        {c.waiting ? <span className="waiting-dot" role="img" aria-label="Waiting for your answer" title="Waiting for your answer" /> : c.running && <span className="spinner" role="img" aria-label="Working" />}
      </a>
      <Menu
        label={`Options for “${title}”`} className="icon-btn small row-menu" trigger={<Ellipsis size={16} />}
        items={[
          { id: 'rename', label: 'Rename', icon: <Pencil size={16} />, onSelect: () => setMode('rename') },
          { id: 'delete', label: 'Delete', icon: <Trash2 size={16} />, danger: true, onSelect: () => setMode('delete') },
        ]}
      />
    </li>
  )
})
