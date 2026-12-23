import { ArrowUp, AudioLines, Brain, ChevronDown, FileText, Mic, Paperclip, ShieldCheck, Square, TriangleAlert, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { Agent, Message, PermissionMode } from '../../shared/types.ts'
import { effortOptions, modelOptions, modeOptions, type Option } from '../lib/agents.ts'
import { canListen, listen, listensLocally, speechLanguage, UNSUPPORTED } from '../lib/speech.ts'
import { attachmentDraft, filesIn, formatSize, noRoom, setAttachmentDraft, toAttachment, type Attachment } from '../lib/attachments.ts'
import { useFileDrop } from '../lib/fileDrop.ts'
import { draftKey, storage } from '../lib/storage.ts'
import { toastError, toastInfo } from '../lib/toast.ts'
import { isNarrow } from '../lib/util.ts'
import { Menu } from './Menu.tsx'
import { LanguageMenu, VoiceBar } from './VoiceBar.tsx'

/** A chat begun in voice mode opens in voice mode: when that was last asked for. */
let voiceCarriedAt = 0

function Picker({ label, options, value, onChange, icon, lead }: {
  label: string; options: Option[]; value: string; onChange: (id: string) => void; icon?: boolean; lead?: ReactNode
}) {
  if (options.length < 2) return null
  const current = options.find((o) => o.id === value)
  const risky = current?.risky
  return (
    <Menu
      label={`${label}: ${current?.label ?? value}`} side="top" className={`pill ${risky ? 'risky' : ''} ${icon || lead ? 'has-icon' : ''}`}
      trigger={<>
        {icon && (risky ? <TriangleAlert size={15} /> : <ShieldCheck size={15} />)}
        {lead}
        <span className="ellipsis">{current?.label ?? value}</span><ChevronDown size={14} />
      </>}
      items={options.map((o) => ({
        id: o.id, label: o.label, description: o.description, checked: o.id === value, danger: o.risky,
        icon: icon ? (o.risky ? <TriangleAlert size={16} /> : <ShieldCheck size={16} />) : undefined,
        onSelect: () => { if (o.id !== value) onChange(o.id) },
      }))}
    />
  )
}

export function Composer({ id, agent, model, effort, mode, running = false, waiting = false, last, blocked, placeholder, onSend, onStop, onModel, onEffort, onMode, extra }: {
  /** Conversation id, or 'new': drafts are kept under it. */
  id: string
  agent: Agent | undefined; model: string; effort: string; mode: string
  running?: boolean
  waiting?: boolean
  /** The newest message, which voice mode reads aloud. */
  last?: Message
  /** Nothing can be sent now. */
  blocked?: boolean
  placeholder: string
  /** Resolves to false when it failed; the text then returns to the box. */
  onSend: (text: string, attachments?: Attachment[]) => Promise<boolean>
  onStop?: () => Promise<void>
  /** One more button for the bar. */
  extra?: ReactNode
  onModel: (id: string) => void; onEffort: (id: string) => void; onMode: (id: PermissionMode) => void
}) {
  const [text, setText] = useState(() => storage.get(draftKey(id)))
  const [busy, setBusy] = useState(false)
  const box = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const [attachments, setAttachments] = useState(() => attachmentDraft(id))
  const [preparing, setPreparing] = useState(0)
  const takesFiles = agent !== undefined && agent.kind !== 'generic'
  const changeAttachments = (change: (now: Attachment[]) => Attachment[]) => {
    const next = change(attachmentDraft(id))
    setAttachmentDraft(id, next)
    setAttachments(next)
  }
  const attach = async (files: File[]) => {
    if (!files.length || !agent) return
    if (!takesFiles) return toastError(`${agent.name} can't receive files from here. Claude and Codex can.`)
    setPreparing((n) => n + 1)
    for (const file of files) {
      try {
        const next = await toAttachment(file)
        const problem = noRoom(attachmentDraft(id), next)
        if (problem) { toastError(problem); break }
        changeAttachments((now) => [...now, next])
      } catch (e) {
        toastError(e)
      }
    }
    setPreparing((n) => n - 1)
  }

  const [carried] = useState(() => Date.now() - voiceCarriedAt < 10_000)
  const [voice, setVoice] = useState(carried)
  const dropping = useFileDrop(!voice, (transfer) => void attach(filesIn(transfer)))
  const [dictating, setDictating] = useState('') // the language, while it listens
  const dictation = useRef<{ stop(): void; cancel(): void } | null>(null)
  useEffect(() => {
    voiceCarriedAt = 0
    return () => dictation.current?.cancel()
  }, [])
  useLayoutEffect(() => {
    const t = box.current
    if (!t) return
    t.style.height = 'auto'
    t.style.height = `${t.scrollHeight}px`
  }, [text, voice])
  useLayoutEffect(() => {
    const t = box.current
    if (!t) return
    if (!isNarrow()) t.focus() // on a phone this would open the keyboard
    t.setSelectionRange(t.value.length, t.value.length)
  }, [voice])
  const endDictation = () => {
    dictation.current?.cancel()
    dictation.current = null
    setDictating('')
  }
  const dictate = async (lang: string) => {
    if (!canListen()) return toastError(UNSUPPORTED)
    endDictation()
    const local = await listensLocally(lang)
    if (!box.current) return // left meanwhile
    if (!local && !storage.get('dictation-noted')) {
      storage.set('dictation-noted', '1')
      toastInfo("Your browser's speech service (Google in Chrome, Apple in Safari) turns your voice into text.")
    }
    const before = box.current.value.trimEnd()
    setDictating(lang)
    dictation.current = listen(lang, local, (heard) => change(before ? `${before} ${heard}` : heard), (error) => {
      if (error) toastError(error)
      dictation.current = null
      setDictating('')
      box.current?.focus()
    })
  }

  const change = (value: string) => {
    setText(value)
    storage.set(draftKey(id), value)
  }
  const canSend = !running && !blocked && !busy && !preparing && (attachments.length ? takesFiles : text.trim() !== '')
  const send = async () => {
    if (!canSend) return
    endDictation()
    const sent = text
    const sentAttachments = attachments
    setBusy(true)
    change('')
    changeAttachments(() => [])
    if (!(await onSend(sent.trim(), sentAttachments))) {
      changeAttachments((now) => [...sentAttachments, ...now])
      const typedSince = box.current?.value ?? ''
      change(typedSince ? `${sent}\n${typedSince}` : sent)
    }
    setBusy(false)
  }
  const stop = async () => {
    setBusy(true)
    await onStop?.()
    setBusy(false)
  }

  if (voice) {
    return (
      <VoiceBar
        running={running} waiting={waiting} blocked={blocked ?? false} last={last} fresh={carried} onStop={onStop}
        onSend={async (said) => {
          if (id === 'new') voiceCarriedAt = Date.now() + 60_000 // creating the chat may take a moment
          const ok = await onSend(said)
          if (!ok) voiceCarriedAt = 0 // otherwise the chat that opens has already taken it
          return ok
        }}
        onClose={(unsent) => { setVoice(false); if (unsent) change(unsent) }}
      />
    )
  }
  return (
    <form className="composer" onSubmit={(e) => { e.preventDefault(); void send() }}>
      {dropping && <div className="drop-hint"><Paperclip size={28} />{takesFiles || !agent ? 'Drop to add to your message' : `${agent.name} can't receive files`}</div>}
      {(attachments.length > 0 || preparing > 0) && (
        <ul className="attachments" aria-label="Files to send">
          {attachments.map((a, n) => (
            <li key={a.id} className={a.kind}>
              {a.kind === 'image' ? <img src={a.preview} alt={`Image ${n + 1}`} />
                : <span className="file-chip"><FileText size={20} /><span><span className="ellipsis">{a.name}</span><small>{formatSize(a.size)}</small></span></span>}
              <button type="button" aria-label={`Remove ${a.kind === 'image' ? `image ${n + 1}` : a.name}`} title="Remove" onClick={() => changeAttachments((now) => now.filter((x) => x.id !== a.id))}><X size={13} /></button>
            </li>
          ))}
          {preparing > 0 && <li className="skeleton" aria-label="Preparing file" />}
        </ul>
      )}
      <textarea
        ref={box} rows={1} value={text} placeholder={placeholder} aria-label="Message" enterKeyHint="send"
        onChange={(e) => change(e.target.value)}
        onPaste={(e) => {
          const files = filesIn(e.clipboardData)
          if (!files.length) return
          e.preventDefault()
          void attach(files)
        }}
        onKeyDown={(e) => {
          // keyCode 229: Safari reports the Enter that finishes an IME word after composition has ended.
          if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return
          e.preventDefault()
          void send()
        }}
      />
      <div className="composer-bar">
        {takesFiles && <>
          <button type="button" className="icon-btn" aria-label="Add files" title="Add files or images (you can also paste or drop them)" onClick={() => picker.current?.click()}><Paperclip size={18} /></button>
          <input ref={picker} type="file" multiple hidden onChange={(e) => { void attach([...(e.target.files ?? [])]); e.target.value = '' }} />
        </>}
        {agent && <>
          <Picker label="Permissions" icon options={modeOptions(agent)} value={mode} onChange={(m) => onMode(m as PermissionMode)} />
          <Picker label="Model" options={modelOptions(agent, model)} value={model} onChange={onModel} />
          <Picker label="Thinking" lead={<Brain size={15} />} options={effortOptions(agent, model)} value={effort} onChange={onEffort} />
        </>}
        {extra}
        <span className="grow" />
        {dictating && <LanguageMenu lang={dictating} onChange={(l) => void dictate(l)} />}
        <button
          type="button" className={`icon-btn ${dictating ? 'recording' : ''}`} aria-pressed={!!dictating} disabled={!agent}
          aria-label={dictating ? 'Stop dictating' : 'Dictate'} title={dictating ? 'Stop dictating' : 'Dictate: speak instead of typing'}
          onClick={() => (dictating ? dictation.current?.stop() : void dictate(speechLanguage()))}
        ><Mic size={18} /></button>
        <button
          type="button" className="icon-btn" aria-label="Voice mode" title="Voice mode: talk and hear the replies" disabled={blocked || !agent}
          onClick={() => { if (!canListen()) return toastError(UNSUPPORTED); endDictation(); setVoice(true) }}
        ><AudioLines size={18} /></button>
        {running
          ? <button type="button" className="send" aria-label="Stop" title="Stop" disabled={busy} onClick={stop}><Square size={13} fill="currentColor" /></button>
          : <button type="submit" className="send" aria-label="Send" title="Send" disabled={!canSend}><ArrowUp size={20} /></button>}
      </div>
    </form>
  )
}
