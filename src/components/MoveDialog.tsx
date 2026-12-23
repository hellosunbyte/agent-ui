import { useState } from 'react'
import type { Conversation } from '../../shared/types.ts'
import { folderName } from '../lib/util.ts'
import { Dialog } from './Dialog.tsx'
import { FolderDialog } from './FolderDialog.tsx'

/** Changes the folder of a chat that has already begun. */
export function MoveDialog({ conversation: c, onMove, onClose }: {
  conversation: Conversation; onMove: (cwd: string, copyFiles: boolean) => Promise<boolean>; onClose: () => void
}) {
  const [picked, setPicked] = useState('')
  const [busy, setBusy] = useState(false)
  const hasFiles = c.workspace && c.messages.some((m) => m.parts.some((p) => p.type === 'file' || p.type === 'image'))

  const move = async (cwd: string, copyFiles: boolean) => {
    setBusy(true)
    if (await onMove(cwd, copyFiles)) onClose()
    else setBusy(false)
  }

  if (picked) {
    return (
      <Dialog key="copy" title="Copy the files too?" onClose={onClose}>
        <p className="dialog-intro">
          From your next message, the agent works in “{folderName(picked)}”. Should the files of this chat, yours and the agent's, be copied there?
          Nothing in that folder is replaced.
        </p>
        <footer className="dialog-foot">
          <button className="btn" disabled={busy} onClick={onClose}>Cancel</button>
          <span className="grow" />
          <button className="btn" disabled={busy} onClick={() => move(picked, false)}>Don't copy</button>
          <button className="btn primary" data-autofocus disabled={busy} onClick={() => move(picked, true)}>Copy files</button>
        </footer>
      </Dialog>
    )
  }
  return (
    <FolderDialog
      key="pick" start={c.workspace ? '' : c.cwd} onClose={onClose}
      onPick={(path) => { if (hasFiles) setPicked(path); else if (!busy) void move(path, false) }}
      onNone={c.workspace ? undefined : () => { if (!busy) void move('', false) }}
    />
  )
}
