import { ChevronDown, Folder, PanelLeft, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { startEffort, startMode, startModel } from '../lib/agents.ts'
import { api } from '../lib/api.ts'
import { setAttachmentDraft, toMessage, type Attachment } from '../lib/attachments.ts'
import { draftKey, rememberChoice, rememberedChoice, rememberFolder, storage } from '../lib/storage.ts'
import { toastError } from '../lib/toast.ts'
import { useApp } from '../lib/useAppData.ts'
import { folderName, openChat } from '../lib/util.ts'
import { AgentBadge } from './AgentBadge.tsx'
import { Composer } from './Composer.tsx'
import { FolderDialog } from './FolderDialog.tsx'
import { Menu } from './Menu.tsx'
import { UsagePanel } from './UsagePanel.tsx'

export function NewChat({ openSidebar, onAgents }: { openSidebar?: () => void; onAgents: () => void }) {
  const { agents: all, refresh } = useApp()
  const agents = useMemo(() => all && all.filter((a) => !a.hidden), [all])
  const [picked, setPicked] = useState(() => storage.get('agent'))
  const [, rerender] = useState(0) // the choices live in localStorage
  const [cwd, setCwd] = useState('') // '': none, files are sent in the chat
  const [choosing, setChoosing] = useState(false)

  const agent = agents?.find((a) => a.id === picked && a.available) ?? agents?.find((a) => a.available)
  const remembered = agent ? rememberedChoice(agent.id) : {}
  const model = agent ? startModel(agent, remembered.model) : ''
  const effort = agent ? startEffort(agent, model, remembered.effort) : ''
  const mode = agent ? startMode(agent, cwd ? remembered.mode : remembered.workspaceMode ?? 'auto-edit') : undefined

  useEffect(() => { document.title = 'Agent UI' }, [])

  const remember = (change: { model?: string; effort?: string; mode?: string; workspaceMode?: string }) => {
    if (agent) rememberChoice(agent.id, change)
    rerender((n) => n + 1)
  }

  const send = async (text: string, attachments: Attachment[] = []) => {
    if (!agent) return false
    try {
      const c = await api.create({ agentId: agent.id, cwd, model, effort, permissionMode: mode })
      storage.set('agent', agent.id)
      if (cwd) rememberFolder(cwd)
      try {
        await api.send(c.id, toMessage(text, attachments))
      } catch (e) {
        storage.set(draftKey(c.id), text) // the chat exists now: go there and try again from its own box
        setAttachmentDraft(c.id, attachments)
        toastError(e)
      }
      void refresh()
      openChat(c.id)
      return true
    } catch (e) {
      toastError(e)
      return false
    }
  }

  return (
    <div className="new-chat">
      <header className="topbar">
        {openSidebar && <button className="icon-btn" aria-label="Show sidebar" title="Show sidebar" onClick={openSidebar}><PanelLeft size={20} /></button>}
        <span className="grow" />
        {agent && <UsagePanel key={agent.id} agent={agent} />}
      </header>
      <div className="welcome">
        <h1>What can I help with?</h1>
        {agents && !agent && (
          <div className="notice">
            <p>There is no AI agent to use yet. Install one, add your own, or show a hidden one.</p>
            <button className="btn primary" onClick={onAgents}>Open Agents</button>
          </div>
        )}
        <Composer
          id="new" agent={agent} model={model} effort={effort} mode={mode ?? ''} blocked={!agent}
          placeholder={agent ? `Message ${agent.name}` : agents ? 'Add an agent to start' : 'Loading…'}
          onSend={send} onModel={(m) => remember({ model: m })} onEffort={(e) => remember({ effort: e })} onMode={(m) => remember(cwd ? { mode: m } : { workspaceMode: m })}
        />
        <div className="choices">
          {agents === null ? <span className="skeleton chip-skeleton" /> : agent && (
            <Menu
              label={`Agent: ${agent.name}`} className="chip"
              trigger={<><AgentBadge id={agent.id} /> <span className="ellipsis">{agent.name}</span> <ChevronDown size={14} /></>}
              items={agents.map((a) => ({
                id: a.id, label: a.name, checked: a.id === agent.id, icon: <AgentBadge id={a.id} />, disabled: !a.available,
                description: a.available ? undefined : 'Not installed on this computer',
                onSelect: () => { setPicked(a.id); storage.set('agent', a.id) },
              }))}
            />
          )}
          <button className="chip" onClick={() => setChoosing(true)} title={cwd || undefined} aria-label={cwd ? `Folder: ${cwd}. Change` : 'Choose a folder'}>
            <Folder size={16} /> <span className="ellipsis">{cwd ? folderName(cwd) : 'No folder'}</span> <ChevronDown size={14} />
          </button>
          {cwd && <button className="icon-btn" aria-label="Don't use a folder" title="Don't use a folder" onClick={() => setCwd('')}><X size={16} /></button>}
        </div>
        <p className="hint center">{cwd ? 'The agent works in this folder and saves everything it makes there.' : 'Files the agent makes are sent to you in the chat. To work in a folder instead, choose one.'}</p>
      </div>
      {choosing && (
        <FolderDialog
          start={cwd} onClose={() => setChoosing(false)}
          onPick={(path) => { setCwd(path); rememberFolder(path); setChoosing(false) }}
        />
      )}
    </div>
  )
}
