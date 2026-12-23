import { ArrowDown, ChevronDown, Folder, PanelLeft, SquareTerminal } from 'lucide-react'
import { startTransition, useCallback, useEffect, useState } from 'react'
import type { Message, PermissionMode, PermissionReply } from '../../shared/types.ts'
import { api } from '../lib/api.ts'
import { toAttachment, toMessage, type Attachment } from '../lib/attachments.ts'
import { textOf } from '../lib/parts.ts'
import { startMode } from '../lib/agents.ts'
import { rememberChoice, rememberedChoice, rememberFolder } from '../lib/storage.ts'
import { toastError, toastInfo } from '../lib/toast.ts'
import { useApp } from '../lib/useAppData.ts'
import { useConversation } from '../lib/useConversation.ts'
import { useStickToBottom } from '../lib/useStickToBottom.ts'
import { copyText, folderName } from '../lib/util.ts'
import { AgentBadge } from './AgentBadge.tsx'
import { Composer } from './Composer.tsx'
import { MoveDialog } from './MoveDialog.tsx'
import { MessageView } from './MessageView.tsx'
import { UsagePanel } from './UsagePanel.tsx'

const FIRST_BATCH = 30

const isWaiting = (m?: Message) => m?.parts.some((p) => p.type === 'permission' && p.status === 'pending') ?? false

export function ChatView({ id, openSidebar, onNewChat }: { id: string; openSidebar?: () => void; onNewChat: () => void }) {
  const { agents, upsert, setOnline } = useApp()
  const { conversation: c, missing, applySummary } = useConversation(id, upsert, setOnline)
  const { scroller, content, atBottom, toBottom } = useStickToBottom()
  const [all, setAll] = useState(false)
  const [moving, setMoving] = useState(false)

  const loaded = c !== null
  // The end of a long chat shows at once; the rest is rendered in the background.
  useEffect(() => { if (loaded) startTransition(() => setAll(true)) }, [loaded])

  const agent = agents?.find((a) => a.id === c?.agentId)
  const last = c?.messages.at(-1)
  const running = c?.running ?? false
  const waiting = running && isWaiting(last)
  const title = c ? c.title || 'New chat' : ''

  useEffect(() => {
    document.title = title ? `${waiting ? '(!) ' : ''}${title}` : 'Agent UI'
  }, [title, waiting])

  const send = useCallback(async (text: string, attachments: Attachment[] = []) => {
    toBottom()
    try {
      await api.send(id, toMessage(text, attachments))
      return true
    } catch (e) {
      toastError(e)
      return false
    }
  }, [id, toBottom])
  const stop = useCallback(() => api.stop(id).then(() => {}, toastError), [id])
  const reply = useCallback(async (requestId: string, answer: PermissionReply) => {
    try {
      await api.reply(id, requestId, answer)
      return true
    } catch (e) {
      toastError(e)
      return false
    }
  }, [id])
  const change = async (changes: { model?: string; effort?: string; permissionMode?: PermissionMode }) => {
    if (!c) return
    try {
      applySummary(await api.patch(id, changes))
      rememberChoice(c.agentId, { ...(changes.model !== undefined && { model: changes.model }), ...(changes.effort !== undefined && { effort: changes.effort }), ...(changes.permissionMode && { [c.workspace ? 'workspaceMode' : 'mode']: changes.permissionMode }) })
    } catch (e) {
      toastError(e)
    }
  }

  const move = async (cwd: string, copyFiles: boolean) => {
    if (!c || cwd === (c.workspace ? '' : c.cwd)) return true
    // What the agent may do freely in a private folder should not silently apply to the user's own.
    const permissionMode = c.workspace && agent ? startMode(agent, rememberedChoice(agent.id).mode) : undefined
    try {
      applySummary(await api.patch(id, { cwd, copyFiles, ...(permissionMode && { permissionMode }) }))
      if (cwd) rememberFolder(cwd)
      const mode = agent?.permissionModes.find((m) => m.id === permissionMode)?.label
      toastInfo(cwd ? `From your next message, the agent works in ${folderName(cwd)}.${mode ? ` Permissions are now “${mode}”.` : ''}` : 'From your next message, files are sent to you in the chat.')
      return true
    } catch (e) {
      toastError(e)
      return false
    }
  }

  const failed = !running && last?.role === 'assistant' && (last.status === 'error' || last.status === 'stopped')
  const lastRequest = failed ? c?.messages.findLast((m) => m.role === 'user') : undefined
  const retry = useCallback(async () => {
    if (!lastRequest) return
    try {
      const attachments = await Promise.all(lastRequest.parts.flatMap((p) => p.type === 'image' || p.type === 'file' ? [fetch(p.url).then(async (r) => {
        if (!r.ok) throw new Error('A file of this message is no longer there.')
        const blob = await r.blob()
        return toAttachment(new File([blob], p.type === 'file' ? p.name : 'image', { type: p.type === 'file' ? '' : blob.type }))
      })] : []))
      await send(textOf(lastRequest.parts), attachments)
    } catch (e) {
      toastError(e)
    }
  }, [send, lastRequest])

  if (missing) {
    return (
      <div className="empty-state">
        <h1>This chat no longer exists</h1>
        <p>It may have been deleted.</p>
        <button className="btn primary" onClick={onNewChat}>Start a new chat</button>
      </div>
    )
  }

  const messages = c ? (all ? c.messages : c.messages.slice(-FIRST_BATCH)) : []
  const usable = agent?.available ?? false
  return (
    <div className="chat">
      <header className="topbar">
        {openSidebar && <button className="icon-btn" aria-label="Show sidebar" title="Show sidebar" onClick={openSidebar}><PanelLeft size={20} /></button>}
        {c && <>
          <div className="chat-title">
            <h1 className="ellipsis" title={title}>{title}</h1>
            <div className="chat-meta">
              <AgentBadge id={c.agentId} size={16} />
              <span className="ellipsis">{agent?.name ?? (agents ? 'Removed agent' : '')}</span>
              {!c.workspace && <>
                <Folder size={13} aria-label="Folder" />
                <span className="ellipsis" title={c.cwd}>{folderName(c.cwd)}</span>
              </>}
            </div>
          </div>
          {agent && <UsagePanel key={agent.id} agent={agent} running={running} tokens={c.tokens} />}
          {c.resumeCommand && (
            <button
              className="btn quiet terminal-btn" title="Copy a command that continues this chat in the terminal" aria-label="Open in terminal: copies a command"
              onClick={async () => { if (await copyText(c.resumeCommand)) toastInfo('Copied. Paste it into your terminal to continue this chat there.') }}
            >
              <SquareTerminal size={16} /> <span>Open in terminal</span>
            </button>
          )}
        </>}
      </header>

      <div className="scroller" ref={scroller} tabIndex={-1}>
        <div className="column messages" ref={content}>
          {!c && <div className="loading-chat" aria-label="Loading chat" role="status">
            <div className="skeleton bubble-skeleton" />
            {[95, 88, 92, 60].map((w) => <div key={w} className="skeleton line" style={{ width: `${w}%` }} />)}
          </div>}
          {messages.map((m) => (
            <MessageView
              key={m.id} message={m} onReply={reply} live={running && m === last}
              onRetry={failed && m === last && lastRequest && usable ? retry : undefined}
            />
          ))}
          {running && last?.role !== 'assistant' && <div className="typing" aria-hidden="true"><i /><i /><i /></div>}
          {c && c.messages.length === 0 && !running && <p className="hint center">Nothing here yet. Write the first message below.</p>}
        </div>
      </div>
      <div className="visually-hidden" role="status">
        {!c ? '' : waiting ? 'The agent needs your answer.' : running ? 'The agent is working.' : last?.role === 'assistant' ? 'The agent has finished.' : ''}
      </div>

      <div className="chat-foot column">
        {!atBottom && <button className="to-bottom" aria-label="Scroll to bottom" title="Scroll to bottom" onClick={toBottom}><ArrowDown size={18} /></button>}
        {c && agents && !usable && (
          <p className="notice inline">
            {agent ? `${agent.name} can't be found on this computer right now, so you can only read this chat.` : 'The agent of this chat was removed, so you can only read it.'}
          </p>
        )}
        <Composer
          id={id} agent={agent} model={c?.model ?? ''} effort={c?.effort ?? ''} mode={c?.permissionMode ?? ''}
          running={running} waiting={waiting} last={last} blocked={!c || !usable}
          placeholder={waiting ? 'Answer the question above first' : agent ? `Message ${agent.name}` : 'Message'}
          onSend={send} onStop={stop} onModel={(model) => change({ model })} onEffort={(effort) => change({ effort })} onMode={(permissionMode) => change({ permissionMode })}
          extra={c && usable && (
            <button
              type="button" className="pill has-icon" disabled={running} onClick={() => setMoving(true)}
              title={running ? 'You can change the folder when the reply has finished' : c.workspace ? 'Choose a folder to work in' : c.cwd}
              aria-label={c.workspace ? 'Choose a folder' : `Folder: ${c.cwd}. Change`}
            >
              <Folder size={15} /> <span className="ellipsis">{c.workspace ? 'No folder' : folderName(c.cwd)}</span><ChevronDown size={14} />
            </button>
          )}
        />
        {moving && c && <MoveDialog conversation={c} onMove={move} onClose={() => setMoving(false)} />}
        <p className="fineprint">AI agents can make mistakes. Check important work.</p>
      </div>
    </div>
  )
}
