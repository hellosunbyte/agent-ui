import { Eye, EyeOff, Pencil, Plus, Trash2 } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import type { Agent } from '../../shared/types.ts'
import { api, errorText } from '../lib/api.ts'
import { formatEnv, joinArgs, parseEnv, splitArgs } from '../lib/args.ts'
import { toastError } from '../lib/toast.ts'
import { useApp } from '../lib/useAppData.ts'
import { AgentBadge } from './AgentBadge.tsx'
import { Dialog } from './Dialog.tsx'

function AgentForm({ agent, onDone }: { agent?: Agent; onDone: () => void }) {
  const { refreshAgents } = useApp()
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    const get = (name: string) => String(form.get(name) ?? '').trim()
    setError('')
    try {
      if (!get('name') || !get('command')) throw new Error('Please fill in a name and a command.')
      const input = {
        name: get('name'),
        command: get('command'),
        args: splitArgs(get('args')),
        models: get('models').split(',').map((m) => m.trim()).filter(Boolean),
        env: parseEnv(get('env')),
      }
      setSaving(true)
      await (agent ? api.updateAgent(agent.id, input) : api.addAgent(input))
      await refreshAgents()
      onDone()
    } catch (err) {
      setError(errorText(err))
      setSaving(false)
    }
  }

  return (
    <form className="agent-form" onSubmit={submit}>
      <div className="agent-fields">
        <label>Name<input className="field" name="name" defaultValue={agent?.name} placeholder="My agent" data-autofocus required maxLength={60} /></label>
        <label>Command
          <input className="field mono" name="command" defaultValue={agent?.command} placeholder="my-agent" required spellCheck={false} autoCapitalize="off" />
          <small>The word you type in the terminal to start it.</small>
        </label>
        <label>Arguments <span className="optional">optional</span>
          <input className="field mono" name="args" defaultValue={agent && joinArgs(agent.args)} placeholder="run --model {model} {prompt}" spellCheck={false} autoCapitalize="off" />
          <small>What comes after the command. <code>{'{prompt}'}</code> is replaced with your message and <code>{'{model}'}</code> with the chosen model. Without <code>{'{prompt}'}</code>, your message is passed on as if you had typed it into the program. Put quotes around anything that contains spaces.</small>
        </label>
        <label>Models <span className="optional">optional</span>
          <input className="field mono" name="models" defaultValue={agent?.models.map((m) => m.id).filter(Boolean).join(', ')} placeholder="small, large" spellCheck={false} autoCapitalize="off" />
          <small>Names to choose from, separated by commas.</small>
        </label>
        <details open={agent && Object.keys(agent.env).length > 0}>
          <summary>More settings</summary>
          <label>Environment variables <span className="optional">optional</span>
            <textarea className="field mono" name="env" rows={3} defaultValue={agent && formatEnv(agent.env)} placeholder="NAME=value" spellCheck={false} autoCapitalize="off" />
            <small>One per line. They are only passed to this agent.</small>
          </label>
        </details>
        {error && <p className="form-error" role="alert">{error}</p>}
      </div>
      <footer className="dialog-foot">
        <span className="grow" />
        <button type="button" className="btn" onClick={onDone}>Cancel</button>
        <button className="btn primary" disabled={saving}>{agent ? 'Save' : 'Add agent'}</button>
      </footer>
    </form>
  )
}

export function AgentsDialog({ onClose }: { onClose: () => void }) {
  const { agents, refreshAgents } = useApp()
  const [editing, setEditing] = useState<Agent | 'new' | null>(null)
  const [deleting, setDeleting] = useState('')

  const remove = async (id: string) => {
    try {
      await api.deleteAgent(id)
      await refreshAgents()
    } catch (e) {
      toastError(e)
    }
    setDeleting('')
  }

  const hide = async (a: Agent) => {
    try {
      await api.hideAgent(a.id, !a.hidden)
      await refreshAgents()
    } catch (e) {
      toastError(e)
    }
  }

  if (editing) {
    return (
      <Dialog key="form" title={editing === 'new' ? 'Add an agent' : `Edit ${editing.name}`} onClose={() => setEditing(null)}>
        <AgentForm agent={editing === 'new' ? undefined : editing} onDone={() => setEditing(null)} />
      </Dialog>
    )
  }
  return (
    <Dialog key="list" title="Agents" onClose={onClose}>
      <p className="hint dialog-intro">The AI assistants you can chat with here. Hidden ones can't be picked for new chats; their old chats stay.</p>
      <ul className="plain-list agent-list">
        {agents === null && Array.from({ length: 4 }, (_, i) => <li key={i} className="skeleton session" />)}
        {agents?.map((a) => (
          <li key={a.id} className={`agent-item ${a.hidden ? 'hidden-agent' : ''}`}>
            <AgentBadge id={a.id} size={30} />
            {deleting === a.id ? <>
              <span className="agent-text">Remove {a.name}? Its chats stay.</span>
              <button className="btn danger small" onClick={() => remove(a.id)}>Remove</button>
              <button className="btn small" autoFocus onClick={() => setDeleting('')}>Keep</button>
            </> : <>
              <span className="agent-text">
                <span className="ellipsis">{a.name}</span>
                <small className={a.available && !a.hidden ? 'ready' : ''}>{a.hidden ? 'Hidden' : a.available ? 'Ready to use' : `Not found on this computer (looked for “${a.command}”)`}</small>
              </span>
              {a.custom ? <>
                <button className="icon-btn" aria-label={`Edit ${a.name}`} title="Edit" onClick={() => setEditing(a)}><Pencil size={16} /></button>
                <button className="icon-btn" aria-label={`Remove ${a.name}`} title="Remove" onClick={() => setDeleting(a.id)}><Trash2 size={16} /></button>
              </> : <small className="tag">Built in</small>}
              <button className="icon-btn" aria-label={`${a.hidden ? 'Show' : 'Hide'} ${a.name}`} title={a.hidden ? 'Show' : 'Hide'} onClick={() => hide(a)}>
                {a.hidden ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </>}
          </li>
        ))}
      </ul>
      <footer className="dialog-foot">
        <button className="btn" onClick={() => setEditing('new')}><Plus size={16} /> Add an agent</button>
        <span className="grow" />
        <button className="btn primary" onClick={onClose}>Done</button>
      </footer>
    </Dialog>
  )
}
