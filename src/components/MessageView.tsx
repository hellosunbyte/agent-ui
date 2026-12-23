import { ChevronRight, CircleAlert, FileText, Lightbulb, RotateCcw, Wrench } from 'lucide-react'
import { memo, useMemo, useState } from 'react'
import type { FilePart, ImagePart, Message, Part, PermissionReply } from '../../shared/types.ts'
import { formatSize } from '../lib/attachments.ts'
import { groupParts, textOf } from '../lib/parts.ts'
import { CopyButton } from './CopyButton.tsx'
import { Markdown } from './Markdown.tsx'
import { PermissionCard } from './PermissionCard.tsx'
import { ToolRow } from './ToolRow.tsx'

export type Reply = (requestId: string, reply: PermissionReply) => Promise<boolean>


const Reasoning = memo(function Reasoning({ text, live }: { text: string; live: boolean }) {
  const [open, setOpen] = useState(false)
  if (!text.trim()) return null
  return (
    <div className="fold">
      <button className="fold-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Lightbulb size={16} /> <span className={live ? 'shimmer' : ''}>Thinking</span> <ChevronRight size={15} className="chevron" />
      </button>
      {open && <div className="reasoning"><Markdown text={text} streaming={live} /></div>}
    </div>
  )
})

const PartView = memo(function PartView({ part, live, onReply }: { part: Part; live: boolean; onReply: Reply }) {
  switch (part.type) {
    case 'text': return part.text.trim() ? <Markdown text={part.text} streaming={live} /> : null
    case 'reasoning': return <Reasoning text={part.text} live={live} />
    case 'tool': return <ToolRow part={part} />
    case 'permission': return <PermissionCard part={part} onReply={onReply} />
    case 'error': return <div className="error-notice" role="alert"><CircleAlert size={18} /><span>{part.text}</span></div>
    default: return null // a newer server may know more kinds
  }
})

function ToolGroup({ parts, count, failed, onReply }: { parts: Part[]; count: number; failed: number; onReply: Reply }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="fold">
      <button className="fold-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Wrench size={16} /> <span>Used {count} tools{failed > 0 && <span className="failed"> · {failed} had a problem</span>}</span> <ChevronRight size={15} className="chevron" />
      </button>
      {open && <div className="group-body">{parts.map((p) => <PartView key={p.id} part={p} live={false} onReply={onReply} />)}</div>}
    </div>
  )
}

const LONG = 1800

function UserMessage({ text, images, files }: { text: string; images: ImagePart[]; files: FilePart[] }) {
  const [open, setOpen] = useState(false)
  const long = text.length > LONG || text.split('\n', 26).length > 25
  return (
    <div className="message user">
      {images.length > 0 && (
        <div className="sent-images">
          {images.map((i) => <a key={i.id} href={i.url} target="_blank" rel="noopener" aria-label="Open the image"><img src={i.url} alt="Sent image" /></a>)}
        </div>
      )}
      {files.length > 0 && (
        <div className="sent-images">
          {files.map((f) => <a key={f.id} className="file-chip" href={f.url} download={f.name} title={`Download ${f.name}`}><FileText size={20} /><span><span className="ellipsis">{f.name}</span><small>{formatSize(f.size)}</small></span></a>)}
        </div>
      )}
      {text && <div className="bubble">
        <div className={long && !open ? 'clamped' : ''}>{text}</div>
        {long && <button className="link-btn" onClick={() => setOpen(!open)}>{open ? 'Show less' : 'Show more'}</button>}
      </div>}
    </div>
  )
}

/** Something is going on, but nothing on the screen shows it. */
function isQuiet(parts: Part[]) {
  const last = parts.at(-1)
  if (!last) return true
  if (last.type === 'text' || last.type === 'reasoning') return !last.text.trim()
  if (last.type === 'image' || last.type === 'file') return true
  return last.type === 'permission' ? last.status !== 'pending' : last.type === 'tool' && last.status !== 'running'
}

export const MessageView = memo(function MessageView({ message: m, live, onReply, onRetry }: {
  message: Message; live: boolean; onReply: Reply; onRetry?: () => void
}) {
  const blocks = useMemo(() => groupParts(m.parts), [m.parts])
  if (m.role === 'user') return <UserMessage text={textOf(m.parts)} images={m.parts.filter((p) => p.type === 'image')} files={m.parts.filter((p) => p.type === 'file')} />
  const lastPart = m.parts.at(-1)
  const text = textOf(m.parts)
  return (
    <div className={`message assistant ${live ? 'live' : ''}`}>
      {blocks.map((b) => b.kind === 'tools'
        ? <ToolGroup key={b.id} parts={b.parts} count={b.count} failed={b.failed} onReply={onReply} />
        : <PartView key={b.part.id} part={b.part} live={live && b.part === lastPart} onReply={onReply} />)}
      {live && isQuiet(m.parts) && <div className="typing" aria-hidden="true"><i /><i /><i /></div>}
      {!live && m.status === 'stopped' && <p className="stopped">Stopped</p>}
      {!live && m.status === 'error' && !m.parts.some((p) => p.type === 'error') && (
        <div className="error-notice" role="alert"><CircleAlert size={18} /><span>Something went wrong before the reply was finished.</span></div>
      )}
      {!live && (text || onRetry) && (
        <div className="message-actions">
          {text && <CopyButton text={() => text} label="Copy reply" />}
          {onRetry && <button className="btn small" onClick={onRetry}><RotateCcw size={14} /> Try again</button>}
        </div>
      )}
    </div>
  )
})
