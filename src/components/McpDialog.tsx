import { Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import type { Agent, McpInput, McpServer, McpStatus } from '../../shared/types.ts'
import { api, errorText } from '../lib/api.ts'
import { formatEnv, joinArgs, parseEnv, splitArgs } from '../lib/args.ts'
import { formatHeaders, parseHeaders, parseMcpJson } from '../lib/mcp.ts'
import { toastError } from '../lib/toast.ts'
import { useApp } from '../lib/useAppData.ts'
import { Dialog } from './Dialog.tsx'

type Way = 'url' | 'command' | 'json'
const WAYS: [Way, string][] = [['url', 'Web address'], ['command', 'Program on this computer'], ['json', 'Paste JSON']]

function McpForm({ server, onDone, onSaved }: { server?: McpServer; onDone: () => void; onSaved: () => void }) {
  const [way, setWay] = useState<Way>(server?.command ? 'command' : 'url')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    const get = (name: string) => String(form.get(name) ?? '').trim()
    setError('')
    setSaving(true)
    let added = 0
    try {
      const base = { name: get('name'), command: '', args: [], env: {}, url: '', headers: {}, enabled: server?.enabled ?? true }
      const inputs: McpInput[] = way === 'json' ? parseMcpJson(get('json')) : [way === 'url'
        ? { ...base, url: get('url'), headers: parseHeaders(get('headers')) }
        : { ...base, command: get('command'), args: splitArgs(get('args')), env: parseEnv(get('env')) }]
      for (const input of inputs) {
        await (server ? api.updateMcp(server.id, input) : api.addMcp(input))
        added++
      }
      onSaved()
      onDone()
    } catch (err) {
      if (added) onSaved()
      setError(errorText(err) + (added ? ` (${added} added before this.)` : ''))
      setSaving(false)
    }
  }

  const plain = { spellCheck: false, autoCapitalize: 'off', autoComplete: 'off' }
  return (
    <form className="agent-form" onSubmit={submit}>
      <div className="ways" role="radiogroup" aria-label="How to connect">
        {WAYS.filter(([id]) => !server || id !== 'json').map(([id, label]) => (
          <label key={id}><input type="radio" name="way" checked={way === id} onChange={() => { setWay(id); setError('') }} /><span>{label}</span></label>
        ))}
      </div>
      <div className="agent-fields">
        {way === 'json' ? (
          <label>JSON from the server's instructions
            <textarea className="field mono" name="json" rows={9} required {...plain} placeholder={'{\n  "mcpServers": {\n    "name": { "command": "npx", "args": ["-y", "some-server"] }\n  }\n}'} />
            <small>The block shown for Claude, Cursor or VS Code works. Fill in your own keys first.</small>
          </label>
        ) : <>
          <label>Name<input className="field" name="name" defaultValue={server?.name} placeholder="notion" data-autofocus required maxLength={40} {...plain} /></label>
          {way === 'url' ? <>
            <label>Web address<input className="field mono" name="url" defaultValue={server?.url} placeholder="https://mcp.example.com/mcp" required {...plain} />
              <small>If it needs you to sign in, you can do that after adding it.</small>
            </label>
            <label>Headers <span className="optional">optional</span>
              <textarea className="field mono" name="headers" rows={2} defaultValue={server && formatHeaders(server.headers)} placeholder="Authorization: Bearer your-key" {...plain} />
              <small>One per line. Only needed if the server gave you a key.</small>
            </label>
          </> : <>
            <label>Command<input className="field mono" name="command" defaultValue={server?.command} placeholder="npx" required {...plain} /></label>
            <label>Arguments <span className="optional">optional</span>
              <input className="field mono" name="args" defaultValue={server && joinArgs(server.args)} placeholder="-y some-mcp-server" {...plain} />
              <small>What comes after the command. Put quotes around anything that contains spaces.</small>
            </label>
            <label>Environment variables <span className="optional">optional</span>
              <textarea className="field mono" name="env" rows={2} defaultValue={server && formatEnv(server.env)} placeholder="API_KEY=your-key" {...plain} />
              <small>One per line.</small>
            </label>
          </>}
        </>}
        <p className="hint">{way === 'url' ? 'The server sees what the agents send to it.' : 'This program runs on your computer with your access to files.'} Only add servers you trust.</p>
        {error && <p className="form-error" role="alert">{error}</p>}
      </div>
      <footer className="dialog-foot">
        <span className="grow" />
        <button type="button" className="btn" onClick={onDone}>Cancel</button>
        <button className="btn primary" disabled={saving}>{server ? 'Save' : 'Add'}</button>
      </footer>
    </form>
  )
}

/** undefined: still checking. A string: the agent itself could not be asked. */
type Checked = Record<string, McpStatus[] | string | undefined>

type Outcome = Pick<McpStatus, 'status' | 'tools' | 'error'>
const outcome = (server: McpServer, checked: Checked[string]): Outcome | undefined =>
  typeof checked === 'string' ? { status: 'failed', tools: [], error: checked } : checked?.find((x) => x.serverId === server.id)

/** Agents for which it went the same way share a line; each sign-in needs its own button. */
function groupAgents(agents: Agent[], server: McpServer, checked: Checked): { agents: Agent[]; outcome?: Outcome }[] {
  const groups = new Map<string, { agents: Agent[]; outcome?: Outcome }>()
  for (const a of agents) {
    const o = outcome(server, checked[a.id])
    const key = o?.status === 'sign-in' ? a.id : JSON.stringify([o?.status, o?.error, o?.tools.length])
    const group = groups.get(key)
    if (group) group.agents.push(a)
    else groups.set(key, { agents: [a], outcome: o })
  }
  return [...groups.values()]
}

function StatusLine({ agents, outcome: s, onSignIn }: { agents: Agent[]; outcome?: Outcome; onSignIn: () => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const signIn = async () => {
    setBusy(true)
    await onSignIn()
    setBusy(false)
  }
  return (
    <li className={s?.status ?? 'checking'}>
      <span className="mcp-agent">{agents.map((a) => a.name).join(', ')}</span>
      {!s ? <span><span className="spinner" /> Checking…</span>
        : s.status === 'connected' ? <span title={s.tools.join('\n')}>Connected, {s.tools.length} {s.tools.length === 1 ? 'tool' : 'tools'}</span>
          : s.status === 'failed' ? <span>Didn't connect: {s.error}</span>
            : <><span>Needs you to sign in</span><button className="btn small" disabled={busy} onClick={signIn}>{busy ? 'Opening…' : 'Sign in'}</button></>}
    </li>
  )
}

export function McpDialog({ onClose }: { onClose: () => void }) {
  const { agents } = useApp()
  const [servers, setServers] = useState<McpServer[] | null>(null)
  const [checked, setChecked] = useState<Checked>({})
  const [editing, setEditing] = useState<McpServer | 'new' | null>(null)
  const [deleting, setDeleting] = useState('')
  /** Set when the browser blocked the sign-in tab. */
  const [link, setLink] = useState('')
  const round = useRef(0)
  const signingIn = useRef(false)
  const able = useMemo(() => (agents ?? []).filter((a) => a.kind !== 'generic' && a.available && !a.hidden), [agents])

  const load = useCallback(async () => {
    const mine = ++round.current
    try {
      const list = await api.mcpServers()
      if (mine !== round.current) return
      setServers(list)
      setChecked({})
      if (!list.some((s) => s.enabled)) return
      await Promise.all(able.map(async (a) => {
        const result = await api.mcpStatus(a.id).catch(errorText)
        if (mine === round.current) setChecked((c) => ({ ...c, [a.id]: result }))
      }))
    } catch (e) {
      toastError(e)
    }
  }, [able])
  useEffect(() => {
    void load()
    return () => { round.current++ }
  }, [load])

  // Coming back from the sign-in tab.
  useEffect(() => {
    const onFocus = () => {
      if (!signingIn.current) return
      signingIn.current = false
      setLink('')
      void load()
    }
    addEventListener('focus', onFocus)
    return () => removeEventListener('focus', onFocus)
  }, [load])

  const signIn = async (agent: Agent, server: McpServer) => {
    const tab = window.open('', '_blank') // now, in the click: later the browser would block it
    try {
      const { url } = await api.mcpSignIn(agent.id, server.id)
      if (!url) { tab?.close(); void load(); return }
      signingIn.current = true
      if (tab) { tab.opener = null; tab.location.href = url } else setLink(url)
    } catch (e) {
      tab?.close()
      toastError(e)
    }
  }
  const change = async (work: Promise<unknown>) => {
    try { await work } catch (e) { toastError(e) }
    setDeleting('')
    void load()
  }

  if (editing) {
    return (
      <Dialog key="form" title={editing === 'new' ? 'Add an MCP server' : `Edit ${editing.name}`} onClose={() => setEditing(null)}>
        <McpForm server={editing === 'new' ? undefined : editing} onDone={() => setEditing(null)} onSaved={load} />
      </Dialog>
    )
  }
  return (
    <Dialog key="list" title="MCP servers" onClose={onClose}>
      <p className="hint dialog-intro">
        Give Claude and Codex extra tools, in all your chats here. Claude asks you before using a tool; Codex decides by itself.
        Servers you already set up in the terminal keep working and aren't listed.
      </p>
      {link && <p className="notice">Your browser blocked the sign-in page. <a href={link} target="_blank" rel="noreferrer">Open it here</a></p>}
      <ul className="plain-list agent-list">
        {servers === null && <li className="skeleton session" />}
        {servers?.length === 0 && <li className="hint mcp-empty">Nothing connected yet.</li>}
        {servers?.map((s) => (
          <li key={s.id} className="mcp-item">
            <div className="mcp-head">
              {deleting === s.id ? <>
                <span className="agent-text">Remove {s.name}?</span>
                <button className="btn danger small" onClick={() => change(api.deleteMcp(s.id))}>Remove</button>
                <button className="btn small" autoFocus onClick={() => setDeleting('')}>Keep</button>
              </> : <>
                <input
                  type="checkbox" role="switch" className="switch" checked={s.enabled} aria-label={`Use ${s.name}`} title={s.enabled ? 'On' : 'Off'}
                  onChange={() => { const { id, ...input } = s; void change(api.updateMcp(id, { ...input, enabled: !s.enabled })) }}
                />
                <span className="agent-text"><span className="ellipsis">{s.name}</span><small className="ellipsis">{s.url || joinArgs([s.command, ...s.args])}</small></span>
                <button className="icon-btn" aria-label={`Edit ${s.name}`} title="Edit" onClick={() => setEditing(s)}><Pencil size={16} /></button>
                <button className="icon-btn" aria-label={`Remove ${s.name}`} title="Remove" onClick={() => setDeleting(s.id)}><Trash2 size={16} /></button>
              </>}
            </div>
            {s.enabled && <ul className="mcp-status">
              {groupAgents(able, s, checked).map((g) => <StatusLine key={g.agents[0].id} {...g} onSignIn={() => signIn(g.agents[0], s)} />)}
            </ul>}
          </li>
        ))}
      </ul>
      <footer className="dialog-foot">
        <button className="btn" onClick={() => setEditing('new')}><Plus size={16} /> Add a server</button>
        {servers?.some((s) => s.enabled) && <button className="icon-btn" aria-label="Check again" title="Check again" onClick={load}><RefreshCw size={16} /></button>}
        <span className="grow" />
        <button className="btn primary" onClick={onClose}>Done</button>
      </footer>
    </Dialog>
  )
}
