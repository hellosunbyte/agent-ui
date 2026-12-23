import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import { refuseStrayFiles } from './lib/fileDrop.ts'
import { applyTheme, currentTheme } from './lib/storage.ts'
import './styles/base.css'
import './styles/sidebar.css'
import './styles/chat.css'
import './styles/parts.css'
import './styles/dialogs.css'
import './styles/usage.css'
import './styles/voice.css'

applyTheme(currentTheme())
refuseStrayFiles()
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
