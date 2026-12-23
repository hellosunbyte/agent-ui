import { Trash2 } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import type { Workspace } from '../../shared/types.ts'
import { api } from '../lib/api.ts'
import { formatSize } from '../lib/attachments.ts'
import { toastError } from '../lib/toast.ts'
import { Dialog } from './Dialog.tsx'

const total = (list: Workspace[]) => formatSize(list.reduce((n, w) => n + w.size, 0))

export function SettingsDialog({ onClose }: { onClose: () => void }) {
  const [folders, setFolders] = useState<Workspace[] | null>(null)
  /** The id of a folder, or 'all'. */
  const [asking, setAsking] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try { setFolders(await api.workspaces()) } catch (e) { toastError(e) }
  }, [])
  useEffect(() => { void load() }, [load])

  const free = (folders ?? []).filter((w) => !w.running)
  const clear = async (list: Workspace[]) => {
    setBusy(true)
    try {
      for (const w of list) await api.clearWorkspace(w.id)
    } catch (e) {
      toastError(e)
    }
    await load()
    setAsking('')
    setBusy(false)
  }
  const confirm = (list: Workspace[]) => <>
    <button className="btn danger small" disabled={busy} onClick={() => clear(list)}>{busy ? 'Deleting…' : 'Delete'}</button>
    <button className="btn small" autoFocus disabled={busy} onClick={() => setAsking('')}>Keep</button>
  </>

  return (
    <Dialog title="Settings" onClose={onClose}>
      <h3 className="settings-title">Working folders{folders && folders.length > 0 && <span>{total(folders)}</span>}</h3>
      <p className="hint dialog-intro">
        A chat without a folder of yours works in a private one. Deleting it frees the space. The chat stays, and so do the files sent in it.
        If you go on with that chat, attach the files again that the agent should work on. Folders you chose yourself are never listed here.
      </p>
      <ul className="plain-list agent-list">
        {folders === null && <li className="skeleton session" />}
        {folders?.length === 0 && <li className="hint mcp-empty">Nothing to delete.</li>}
        {folders?.map((w) => {
          const name = w.title ?? 'Deleted chat'
          return (
            <li key={w.id} className="mcp-item">
              <div className="mcp-head">
                {asking === w.id ? <><span className="agent-text">Delete the working folder of “{name}”? This can't be undone.</span>{confirm([w])}</> : <>
                  <span className="agent-text">
                    {w.title === null ? <span className="ellipsis">{name}</span> : <a className="ellipsis" href={`#/c/${w.id}`} onClick={onClose}>{name}</a>}
                    <small className="ellipsis" title={w.path}>{w.path}</small>
                  </span>
                  <span className="folder-size">{formatSize(w.size)}<small>{w.running ? 'In use' : `${w.files} ${w.files === 1 ? 'file' : 'files'}`}</small></span>
                  <button className="icon-btn" disabled={w.running || busy} aria-label={`Delete the working folder of ${name}`} title={w.running ? 'The agent is working in it' : 'Delete'} onClick={() => setAsking(w.id)}><Trash2 size={16} /></button>
                </>}
              </div>
            </li>
          )
        })}
      </ul>
      <footer className="dialog-foot">
        {asking === 'all'
          ? <><span>Delete {free.length} folders ({total(free)})? This can't be undone.</span>{confirm(free)}</>
          : free.length > 1 && <button className="btn" disabled={busy} onClick={() => setAsking('all')}><Trash2 size={16} /> Delete all</button>}
        <span className="grow" />
        <button className="btn primary" onClick={onClose}>Done</button>
      </footer>
    </Dialog>
  )
}
