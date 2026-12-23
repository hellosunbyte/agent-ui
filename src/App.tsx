import { useCallback, useEffect, useRef, useState } from 'react'
import { AgentsDialog } from './components/AgentsDialog.tsx'
import { ChatView } from './components/ChatView.tsx'
import { McpDialog } from './components/McpDialog.tsx'
import { NewChat } from './components/NewChat.tsx'
import { SettingsDialog } from './components/SettingsDialog.tsx'
import { Sidebar } from './components/Sidebar.tsx'
import { TerminalDialog } from './components/TerminalDialog.tsx'
import { Toasts } from './components/Toasts.tsx'
import { storage } from './lib/storage.ts'
import { AppContext, useAppData } from './lib/useAppData.ts'
import { isNarrow, openNewChat, useRoute } from './lib/util.ts'

export function App() {
  const data = useAppData()
  const id = useRoute()
  const [dialog, setDialog] = useState<'' | 'agents' | 'mcp' | 'terminal' | 'settings'>('')
  const [sidebar, setSidebar] = useState(() => !isNarrow() && storage.get('sidebar') !== 'closed')
  const [newChat, setNewChat] = useState(0) // remounts the new chat screen, which puts the cursor back
  const searchRef = useRef<HTMLInputElement>(null)

  const showSidebar = useCallback((open: boolean) => {
    setSidebar(open)
    if (!isNarrow()) storage.set('sidebar', open ? '' : 'closed')
  }, [])
  const closeDrawer = useCallback(() => { if (isNarrow()) setSidebar(false) }, [])
  const startNew = useCallback(() => {
    openNewChat()
    setNewChat((n) => n + 1)
    closeDrawer()
  }, [closeDrawer])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || document.querySelector('dialog[open]')) return
      const key = e.key.toLowerCase()
      if (key === 'k' && !e.shiftKey) {
        e.preventDefault()
        showSidebar(true)
        requestAnimationFrame(() => searchRef.current?.focus()) // it can't take focus while the sidebar is closed
      } else if (key === 'o' && e.shiftKey) {
        e.preventDefault()
        startNew()
      }
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [showSidebar, startNew])

  useEffect(closeDrawer, [id, closeDrawer])

  const openSidebar = sidebar ? undefined : () => showSidebar(true)
  return (
    <AppContext value={data}>
      <div className={`app ${sidebar ? 'with-sidebar' : ''}`}>
        <Sidebar
          open={sidebar} currentId={id} searchRef={searchRef}
          onClose={() => showSidebar(false)} onNewChat={startNew} onOpen={closeDrawer}
          onAgents={() => setDialog('agents')} onTerminal={() => setDialog('terminal')} onMcp={() => setDialog('mcp')}
          onSettings={() => setDialog('settings')}
        />
        {sidebar && <div className="drawer-backdrop" onClick={() => showSidebar(false)} />}
        <main className="main">
          {!data.online && (
            <div className="offline" role="status">
              <span className="spinner" /> Can't reach Agent UI on this computer. Trying again…
            </div>
          )}
          {id
            ? <ChatView key={id} id={id} openSidebar={openSidebar} onNewChat={startNew} />
            : <NewChat key={newChat} openSidebar={openSidebar} onAgents={() => setDialog('agents')} />}
        </main>
      </div>
      {dialog === 'agents' && <AgentsDialog onClose={() => setDialog('')} />}
      {dialog === 'mcp' && <McpDialog onClose={() => setDialog('')} />}
      {dialog === 'terminal' && <TerminalDialog onClose={() => setDialog('')} />}
      {dialog === 'settings' && <SettingsDialog onClose={() => setDialog('')} />}
      <Toasts />
    </AppContext>
  )
}
