import { Bot, Check, ChevronRight, CircleAlert, FileText, Globe, ListTodo, Pencil, Search, SquareTerminal, Wrench } from 'lucide-react'
import { memo, useState } from 'react'
import type { ToolPart } from '../../shared/types.ts'
import { toolIcon, toolLabel, type ToolIcon } from '../lib/tools.ts'
import { PlainText, ToolInput } from './ToolInput.tsx'

const ICONS: Record<ToolIcon, typeof Bot> = {
  terminal: SquareTerminal, read: FileText, edit: Pencil, search: Search, web: Globe, agent: Bot, list: ListTodo, other: Wrench,
}
export function ToolGlyph({ name, size = 16 }: { name: string; size?: number }) {
  const Icon = ICONS[toolIcon(name)]
  return <Icon size={size} aria-hidden="true" />
}

export const ToolRow = memo(function ToolRow({ part }: { part: ToolPart }) {
  const [open, setOpen] = useState(false)
  return (
    <div className={`tool ${open ? 'open' : ''}`}>
      <button className="tool-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <ToolGlyph name={part.name} />
        <span className="tool-name">{toolLabel(part.name)}</span>
        <span className="tool-title ellipsis" title={part.title}>{part.title}</span>
        {part.status === 'running' ? <span className="spinner" role="img" aria-label="Running" />
          : part.status === 'error' ? <CircleAlert size={15} className="failed" aria-label="Had a problem" />
          : <Check size={15} className="ok" aria-label="Done" />}
        <ChevronRight size={15} className="chevron" />
      </button>
      {open && (
        <div className="tool-body">
          <ToolInput input={part.input} />
          {part.output
            ? <><h4>{part.status === 'error' ? 'Problem' : 'Result'}</h4><PlainText text={part.output} /></>
            : part.status !== 'running' && <p className="hint">No output.</p>}
        </div>
      )}
    </div>
  )
})
