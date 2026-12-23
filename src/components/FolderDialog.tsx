import { ArrowUp, Folder, FolderPlus, History, House } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { DirectoryListing } from '../../shared/types.ts'
import { api, errorText } from '../lib/api.ts'
import { recentFolders } from '../lib/storage.ts'
import { useApp } from '../lib/useAppData.ts'
import { folderName } from '../lib/util.ts'
import { Dialog } from './Dialog.tsx'

export function FolderDialog({ start, onPick, onClose, onNone }: {
  start: string; onPick: (path: string) => void; onClose: () => void
  /** Offers to go on without a folder. */
  onNone?: () => void
}) {
  const { conversations } = useApp()
  const [listing, setListing] = useState<DirectoryListing | null>(null)
  const [path, setPath] = useState(start)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  /** Of a new folder; null when none is being made. */
  const [name, setName] = useState<string | null>(null)
  const request = useRef(0)
  const body = useRef<HTMLDivElement>(null)

  const load = useCallback(async (get: () => Promise<DirectoryListing>) => {
    const n = ++request.current
    setLoading(true)
    setError('')
    try {
      const d = await get()
      if (n !== request.current) return
      setListing(d)
      setPath(d.path)
      setName(null)
      body.current?.scrollTo(0, 0)
    } catch (e) {
      if (n === request.current) setError(errorText(e))
    }
    if (n === request.current) setLoading(false)
  }, [])
  const open = useCallback((to?: string) => load(() => api.directories(to)), [load])
  useEffect(() => void open(start || undefined), [open, start])

  const recent = [...new Set([...recentFolders(), ...(conversations ?? []).flatMap((c) => (c.workspace ? [] : [c.cwd]))])].filter(Boolean).slice(0, 5)
  const typed = path.trim() !== (listing?.path ?? start)

  return (
    <Dialog title="Choose a folder" onClose={onClose} className="tall">
      <form className="path-row" onSubmit={(e) => { e.preventDefault(); void open(path.trim()) }}>
        <button type="button" className="icon-btn" aria-label="Home folder" title="Home folder" onClick={() => open()}><House size={18} /></button>
        <button type="button" className="icon-btn" aria-label="Up one folder" title="Up one folder" disabled={!listing?.parent} onClick={() => listing?.parent && open(listing.parent)}><ArrowUp size={18} /></button>
        <input className="field" value={path} aria-label="Folder location" spellCheck={false} autoCapitalize="off" onChange={(e) => setPath(e.target.value)} />
        {typed ? <button className="btn">Go</button> : (
          <button type="button" className="icon-btn" aria-label="New folder" title="New folder" aria-expanded={name !== null} disabled={!listing} onClick={() => setName(name === null ? '' : null)}><FolderPlus size={18} /></button>
        )}
      </form>
      {name !== null && listing && (
        <form className="path-row" onSubmit={(e) => { e.preventDefault(); if (name.trim() && !loading) void load(() => api.createDirectory(listing.path, name)) }}>
          <input
            className="field" value={name} autoFocus placeholder={`Name of the new folder in “${folderName(listing.path)}”`} aria-label="Name of the new folder"
            spellCheck={false} autoCapitalize="off" autoComplete="off" onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setName(null) } }}
          />
          <button className="btn" disabled={!name.trim() || loading}>Create</button>
        </form>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div ref={body} className="folder-body" aria-busy={loading}>
        {recent.length > 0 && (
          <section className="recent">
            <h3>Recent</h3>
            <div>
              {recent.map((r) => (
                <button key={r} className="chip" title={r} onClick={() => onPick(r)}><History size={14} /> <span className="ellipsis">{folderName(r)}</span></button>
              ))}
            </div>
          </section>
        )}
        <h3>{listing ? `Folders in “${folderName(listing.path)}”` : 'Folders'}</h3>
        <ul className="plain-list">
          {!listing && loading && Array.from({ length: 5 }, (_, i) => <li key={i} className="skeleton row" />)}
          {listing?.directories.map((d) => (
            <li key={d.path}><button className="list-btn" onClick={() => open(d.path)}><Folder size={17} /> <span className="ellipsis">{d.name}</span></button></li>
          ))}
          {listing && listing.directories.length === 0 && <li className="hint">There are no folders inside this one.</li>}
        </ul>
      </div>
      <footer className="dialog-foot">
        {onNone && <button className="btn" onClick={onNone}>No folder</button>}
        <span className="grow" />
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={!listing || loading || typed || !!name?.trim()} onClick={() => listing && onPick(listing.path)}>Use this folder</button>
      </footer>
    </Dialog>
  )
}
