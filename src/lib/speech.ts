import { storage } from './storage.ts'

// The browser's own speech recognition and voices. TypeScript's DOM types lack the recognition part.
interface RecognitionResult { isFinal: boolean; 0: { transcript: string } }
export interface Recognition {
  lang: string; continuous: boolean; interimResults: boolean; processLocally?: boolean
  onresult: ((e: { results: ArrayLike<RecognitionResult> }) => void) | null
  onerror: ((e: { error: string }) => void) | null
  onend: (() => void) | null
  start(): void; stop(): void; abort(): void
}
interface RecognitionClass {
  new (): Recognition
  available?(options: { langs: string[]; processLocally: boolean }): Promise<string>
}

const recognitionClass = (): RecognitionClass | undefined => {
  const w = globalThis as { SpeechRecognition?: RecognitionClass; webkitSpeechRecognition?: RecognitionClass }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition
}
export const canListen = () => recognitionClass() !== undefined
export const UNSUPPORTED = "This browser can't turn speech into text. Voice works in Chrome, Edge and Safari."

export const LANGUAGES = [
  ['en-US', 'English (US)'], ['en-GB', 'English (UK)'], ['en-IN', 'English (India)'], ['si-LK', 'සිංහල'], ['ta-LK', 'தமிழ்'], ['hi-IN', 'हिन्दी'],
  ['es-ES', 'Español'], ['fr-FR', 'Français'], ['de-DE', 'Deutsch'], ['it-IT', 'Italiano'], ['pt-BR', 'Português'], ['ru-RU', 'Русский'],
  ['ja-JP', '日本語'], ['ko-KR', '한국어'], ['zh-CN', '中文'], ['ar-SA', 'العربية'],
] as const
export function speechLanguage(): string {
  const saved = storage.get('speech-language')
  if (LANGUAGES.some(([id]) => id === saved)) return saved
  return LANGUAGES.find(([id]) => id === navigator.language)?.[0] ?? 'en-US'
}

/** True when this browser can recognise the language without sending the audio anywhere. */
export async function listensLocally(lang: string): Promise<boolean> {
  try {
    return (await recognitionClass()?.available?.({ langs: [lang], processLocally: true })) === 'available'
  } catch {
    return false
  }
}

const ERRORS: Record<string, string> = {
  'not-allowed': 'The microphone is blocked. Allow it for this page in your browser, then try again.',
  'service-not-allowed': 'Speech recognition is turned off in this browser or on this computer.',
  'audio-capture': 'No microphone was found.',
  network: "The browser's speech service can't be reached. Check your internet connection.",
  'language-not-supported': "This browser can't understand this language. Choose another one.",
}

/** One listening session. `onText` gets everything heard so far; `onEnd` is always called exactly once. */
export function listen(lang: string, local: boolean, onText: (text: string) => void, onEnd: (error: string) => void): { stop(): void; cancel(): void } {
  const r = new (recognitionClass()!)()
  let error = ''
  let over = false
  const end = () => { if (!over) { over = true; onEnd(error) } }
  r.lang = lang
  r.continuous = true
  r.interimResults = true
  if (local) r.processLocally = true
  r.onresult = (e) => { if (!over) onText(Array.from(e.results, (x) => x[0].transcript.trim()).filter(Boolean).join(' ')) }
  r.onerror = (e) => { if (e.error !== 'no-speech' && e.error !== 'aborted') error = ERRORS[e.error] ?? `Speech recognition failed (${e.error}).` }
  r.onend = end
  try { r.start() } catch (e) { error = (e as Error).message; queueMicrotask(end) }
  return { stop: () => r.stop(), cancel: () => { over = true; r.abort() } }
}

/** Markdown as it should sound. Code and tables are for reading, not for listening. */
export function toSpeech(markdown: string): string {
  return markdown
    .replace(/^ {0,3}(```|~~~)[\s\S]*?(^ {0,3}\1.*$|$(?![\s\S]))/gm, '\nThe code is on the screen.\n')
    .replace(/(^\s*\|.*\|\s*$\n?)+/gm, '\nThe table is on the screen.\n')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'link')
    .replace(/^\s*(#{1,6}\s+|>\s?|[-*+]\s+(\[[ x]\]\s+)?)/gm, '')
    .replace(/^\s*([-*_]\s*){3,}$/gm, '')
    .replace(/`([^`\n]*)`/g, '$1')
    .replace(/(\*\*|__|~~)(.+?)\1/g, '$2')
    .replace(/(^|[\s(])[*_]([^*_\n]+)[*_]/g, '$1$2')
    .trim()
}

/** The part of a growing text, from `from`, that is complete enough to say. Never stops inside a code block or table. */
export function readyToSay(text: string, from: number, done: boolean): number {
  if (done) return text.length
  let end = from
  for (const m of text.slice(from).matchAll(/[.!?…。！？।](?=\s)|\n/g)) end = from + m.index + m[0].length
  const fences = [...text.slice(0, end).matchAll(/^ {0,3}(```|~~~)/gm)]
  if (fences.length % 2) end = Math.min(end, fences.at(-1)!.index)
  const table = /(^[ \t]*\|.*(\n|$))+$/m.exec(text.slice(from, end))
  if (table && from + table.index + table[0].length === end) end = from + table.index
  return Math.max(from, end)
}

/** Short pieces: browsers cut off long utterances. */
export function sentences(text: string): string[] {
  return text.split(/\n+|(?<=[.!?…。！？।])\s+/).flatMap((s) => s.match(/.{1,220}(?=\s|$)|.{1,220}/g) ?? []).map((s) => s.trim()).filter((s) => /[\p{L}\p{N}]/u.test(s))
}

export function voiceFor(lang: string): SpeechSynthesisVoice | undefined {
  const all = globalThis.speechSynthesis?.getVoices() ?? []
  const norm = (l: string) => l.replace('_', '-').toLowerCase()
  const same = all.filter((v) => norm(v.lang) === norm(lang))
  const near = same.length ? same : all.filter((v) => norm(v.lang).split('-')[0] === norm(lang).split('-')[0])
  return near.find((v) => v.default) ?? near.find((v) => v.localService) ?? near[0]
}
