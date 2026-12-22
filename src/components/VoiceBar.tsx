import { ChevronDown, Languages, Mic, Pause, SkipForward, Square, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Message } from '../../shared/types.ts'
import { textOf } from '../lib/parts.ts'
import { LANGUAGES, listen, listensLocally, readyToSay, sentences, speechLanguage, toSpeech, voiceFor } from '../lib/speech.ts'
import { storage } from '../lib/storage.ts'
import { toastError } from '../lib/toast.ts'
import { Menu } from './Menu.tsx'

const SEND_AFTER_MS = 1800
/** The microphone does not stay open when nobody talks. */
const GIVE_UP_AFTER_MS = 60_000
/** Lets the last sound of the reply fade, so it isn't heard as the user's. */
const LISTEN_DELAY_MS = 350

export function LanguageMenu({ lang, onChange }: { lang: string; onChange: (lang: string) => void }) {
  const label = LANGUAGES.find(([id]) => id === lang)?.[1] ?? lang
  return (
    <Menu
      label={`Spoken language: ${label}`} side="top" className="pill"
      trigger={<><Languages size={15} /><span className="ellipsis">{label}</span><ChevronDown size={14} /></>}
      items={LANGUAGES.map(([id, name]) => ({ id, label: name, checked: id === lang, onSelect: () => { storage.set('speech-language', id); onChange(id) } }))}
    />
  )
}

/** Reads text aloud, piece by piece. */
function useSpeaker(lang: string) {
  const [speaking, setSpeaking] = useState(false)
  const queued = useRef(new Set<SpeechSynthesisUtterance>()) // also keeps them alive: Chrome drops events of collected ones
  const [, voicesChanged] = useState(0)
  useEffect(() => {
    const synth = globalThis.speechSynthesis
    if (!synth) return
    const changed = () => voicesChanged((n) => n + 1)
    synth.addEventListener?.('voiceschanged', changed)
    return () => {
      synth.removeEventListener?.('voiceschanged', changed)
      queued.current.clear()
      synth.cancel()
    }
  }, [])

  const say = useCallback((text: string) => {
    const voice = voiceFor(lang)
    if (!voice) return
    for (const sentence of sentences(text)) {
      const u = new SpeechSynthesisUtterance(sentence)
      u.voice = voice
      u.lang = voice.lang
      u.onend = u.onerror = () => {
        queued.current.delete(u)
        if (!queued.current.size) setSpeaking(false)
      }
      queued.current.add(u)
      setSpeaking(true)
      speechSynthesis.speak(u)
    }
  }, [lang])
  const hush = useCallback(() => {
    queued.current.clear()
    setSpeaking(false)
    globalThis.speechSynthesis?.cancel()
  }, [])
  return { speaking, say, hush, mute: !voiceFor(lang) }
}

/** Hands-free talking: listens, sends after a pause, reads the reply aloud, listens again. */
export function VoiceBar({ running, waiting, blocked, last, fresh, onSend, onStop, onClose }: {
  running: boolean
  /** The agent waits for a click. Permissions are never given by voice. */
  waiting: boolean
  blocked: boolean
  last?: Message
  /** The chat was started by voice, so its first reply is read too. */
  fresh: boolean
  onSend: (text: string) => Promise<boolean>
  onStop?: () => Promise<void>
  /** `unsent`: what was said but could not be sent. */
  onClose: (unsent?: string) => void
}) {
  const [lang, setLang] = useState(speechLanguage)
  const [local, setLocal] = useState<boolean | null>(null)
  const [heard, setHeard] = useState('')
  const [paused, setPaused] = useState(false)
  const [sending, setSending] = useState(false)
  const { speaking, say, hush, mute } = useSpeaker(lang)

  useEffect(() => {
    let gone = false
    setLocal(null)
    void listensLocally(lang).then((l) => { if (!gone) setLocal(l) })
    return () => { gone = true }
  }, [lang])

  // What was on the screen before voice mode began is not read.
  const said = useRef(fresh || last?.role !== 'assistant' ? { id: '', to: 0 } : { id: last.id, to: textOf(last.parts).length })
  useEffect(() => {
    if (last?.role !== 'assistant') return
    if (said.current.id !== last.id) said.current = { id: last.id, to: 0 }
    const text = textOf(last.parts)
    const done = last.status !== 'streaming'
    const to = readyToSay(text, said.current.to, done)
    if (to > said.current.to) {
      const next = text.slice(said.current.to, to)
      said.current.to = to
      say(toSpeech(next))
    }
  }, [last, say])
  const failed = last?.role === 'assistant' && last.status === 'error' ? last.id : ''
  const knownFailure = useRef(fresh ? '' : failed)
  useEffect(() => {
    if (!failed || failed === knownFailure.current) return
    knownFailure.current = failed
    if (lang.startsWith('en')) say('Something went wrong. The details are on the screen.')
  }, [failed, lang, say])
  useEffect(() => { if (waiting && lang.startsWith('en')) say('I need your answer on the screen.') }, [waiting, lang, say])

  useEffect(() => setSending(false), [running, last?.id])

  const phase = paused ? 'paused' : speaking ? 'speaking' : waiting ? 'waiting' : blocked || sending || running ? 'thinking' : 'listening'

  const send = useRef(onSend)
  const close = useRef(onClose)
  useEffect(() => { send.current = onSend; close.current = onClose })
  useEffect(() => {
    if (phase !== 'listening' || local === null) return
    let session: ReturnType<typeof listen> | undefined
    let over = false
    let silence = 0
    let text = ''
    let quickEnds = 0
    const since = Date.now()
    setHeard('')
    const start = () => {
      const began = Date.now()
      session = listen(lang, local, (t) => {
        text = t
        setHeard(t)
        clearTimeout(silence)
        silence = window.setTimeout(() => session?.stop(), SEND_AFTER_MS)
      }, async (error) => {
        clearTimeout(silence)
        if (over) return
        if (error) {
          toastError(error)
          return setPaused(true)
        }
        if (text) {
          over = true
          setSending(true)
          if (!(await send.current(text))) close.current(text)
          return
        }
        // Browsers end a session after some silence: carry on, but not for ever.
        quickEnds = Date.now() - began < 500 ? quickEnds + 1 : 0
        if (quickEnds > 3 || Date.now() - since > GIVE_UP_AFTER_MS) return setPaused(true)
        start()
      })
    }
    const delay = setTimeout(start, LISTEN_DELAY_MS)
    return () => {
      over = true
      clearTimeout(delay)
      clearTimeout(silence)
      session?.cancel()
    }
  }, [phase, lang, local])

  const skip = () => {
    if (last) said.current = { id: last.id, to: Infinity }
    hush()
  }
  const status = {
    listening: heard || 'Listening…', paused: 'Paused. Press the microphone to talk.', speaking: 'Speaking…',
    thinking: 'Working on it…', waiting: 'Your answer is needed above.',
  }[phase]
  const main = {
    listening: { label: 'Pause', icon: <Pause size={20} />, act: () => setPaused(true) },
    paused: { label: 'Talk', icon: <Mic size={20} />, act: () => setPaused(false) },
    speaking: { label: 'Skip', icon: <SkipForward size={20} />, act: skip },
    thinking: running && onStop ? { label: 'Stop', icon: <Square size={16} fill="currentColor" />, act: () => void onStop() } : null,
    waiting: null,
  }[phase]
  return (
    <section className="voice" aria-label="Voice mode">
      <div className="voice-main">
        <span className={`voice-orb ${phase}`} aria-hidden="true"><i /><i /><i /><i /></span>
        <p className="voice-status" role="status">{status}</p>
        {main && <button className="send" aria-label={main.label} title={main.label} onClick={main.act}>{main.icon}</button>}
        <button className="icon-btn" aria-label="End voice mode" title="End voice mode" onClick={() => { hush(); onClose() }}><X size={20} /></button>
      </div>
      <div className="voice-foot">
        <LanguageMenu lang={lang} onChange={(l) => { hush(); setLang(l) }} />
        <small>
          {mute && 'No voice for this language is installed here, so replies stay on the screen. '}
          {local ? 'Your speech is recognised on this computer.' : "Your browser's speech service (Google in Chrome, Apple in Safari) turns your voice into text."}
        </small>
      </div>
    </section>
  )
}
