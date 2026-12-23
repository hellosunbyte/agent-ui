import { useEffect, useRef, useState } from 'react'

const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files') ?? false

/** Without this the browser leaves the app and opens a file that is dropped where nothing takes it. */
export function refuseStrayFiles(): void {
  addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    e.dataTransfer!.dropEffect = 'none'
  })
  addEventListener('drop', (e) => { if (hasFiles(e)) e.preventDefault() })
}

/** Takes files dropped anywhere on the page, except while a dialog is open. True while they are held over it. */
export function useFileDrop(active: boolean, onDrop: (transfer: DataTransfer) => void): boolean {
  const [over, setOver] = useState(false)
  const latest = useRef(onDrop)
  useEffect(() => { latest.current = onDrop })
  useEffect(() => {
    if (!active) return
    let ended: ReturnType<typeof setTimeout> | undefined
    const takes = (e: DragEvent) => hasFiles(e) && !document.querySelector('dialog[open]')
    const dragover = (e: DragEvent) => {
      if (!takes(e)) return
      e.preventDefault()
      e.dataTransfer!.dropEffect = 'copy'
      setOver(true)
      // It repeats while files are held here, moving or not; a cancelled drag does not always say that it ended.
      clearTimeout(ended)
      ended = setTimeout(() => setOver(false), 1000)
    }
    const dragleave = (e: DragEvent) => { if (!e.relatedTarget) setOver(false) } // left the window
    const drop = (e: DragEvent) => {
      setOver(false)
      if (!takes(e)) return
      e.preventDefault()
      latest.current(e.dataTransfer!)
    }
    addEventListener('dragover', dragover)
    addEventListener('dragleave', dragleave)
    addEventListener('drop', drop)
    return () => {
      clearTimeout(ended)
      removeEventListener('dragover', dragover)
      removeEventListener('dragleave', dragleave)
      removeEventListener('drop', drop)
      setOver(false)
    }
  }, [active])
  return over
}
