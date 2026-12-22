import { ChevronDown, Folder, PanelLeft } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type { ImageInput } from '../../shared/types.ts'
import { startEffort, startMode, startModel } from '../lib/agents.ts'
import { api } from '../lib/api.ts'
import { setImageDraft } from '../lib/images.ts'
import { draftKey, recentFolders, rememberChoice, rememberedChoice, rememberFolder, storage } from '../lib/storage.ts'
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
  const [cwd, setCwd] = useState(() => recentFolders()[0] ?? '')
  const [choosing, setChoosing] = useState(false)

  const agent = agents?.find((a) => a.id === picked && a.available) ?? agents?.find((a) => a.available)
  const remembered = agent ? rememberedChoice(agent.id) : {}
  const model = agent ? startModel(agent, remembered.model) : ''
  const effort = agent ? startEffort(agent, model, remembered.effort) : ''
  const mode = agent ? startMode(agent, remembered.mode) : undefined

  useEffect(() => { document.title = 'Agent UI' }, [])
  useEffect(() => {
    if (cwd || !agents) return
    api.directories().then((d) => setCwd((now) => now || d.path), () => { /* sending asks for it again */ })
  }, [cwd, agents])

  const remember = (change: { model?: string; effort?: string; mode?: string }) => {
    if (agent) rememberChoice(agent.id, change)
    rerender((n) => n + 1)
  }

  const send = async (text: string, images: ImageInput[] = []) => {
    if (!agent) return false
    try {
      const folder = cwd || (await api.directories()).path
      const c = await api.create({ agentId: agent.id, cwd: folder, model, effort, permissionMode: mode })
      storage.set('agent', agent.id)
      rememberFolder(folder)
      try {
        await api.send(c.id, { text, images })
      } catch (e) {
        storage.set(draftKey(c.id), text) // the chat exists now: go there and try again from its own box
        setImageDraft(c.id, images.map((i) => ({ ...i, id: crypto.randomUUID(), preview: `data:${i.mediaType};base64,${i.data}` })))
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
          onSend={send} onModel={(m) => remember({ model: m })} onEffort={(e) => remember({ effort: e })} onMode={(m) => remember({ mode: m })}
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
          <button className="chip" onClick={() => setChoosing(true)} title={cwd || undefined} aria-label={`Folder: ${cwd || 'Home folder'}. Change`}>
            <Folder size={16} /> <span className="ellipsis">{cwd ? folderName(cwd) : 'Home folder'}</span> <ChevronDown size={14} />
          </button>
        </div>
        <p className="hint center">The agent works with the files in the folder you choose.</p>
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
