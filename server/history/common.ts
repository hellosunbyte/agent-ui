import { createReadStream } from 'node:fs'
import { open, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pipeline } from 'node:stream'
import { createZstdDecompress } from 'node:zlib'
import type { Message, Part } from '../../shared/types.ts'

export type Json = Record<string, any>

export interface SessionMeta { sessionId: string; title: string; cwd: string }
export interface SessionFile { path: string; sessionId: string; mtime: number; size: number }
export interface LoadedSession { title: string; cwd: string; updatedAt: number; messages: Message[] }

export const SESSION_ID = /^[0-9a-f-]{36}$/i
const MAX_OUTPUT = 20_000

export function configDir(value: string | undefined, fallback: string): string {
  if (!value) return path.join(os.homedir(), fallback)
  return value === '~' || value.startsWith('~/') ? path.join(os.homedir(), value.slice(1)) : value
}

export function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException)?.code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

export function parseLine(line: string): Json | null {
  try {
    const value = JSON.parse(line)
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null
  } catch {
    return null
  }
}

function openText(file: string): AsyncIterable<string> {
  const source = createReadStream(file, { highWaterMark: 1 << 18 })
  if (!file.endsWith('.zst')) return source.setEncoding('utf8') as AsyncIterable<string>
  // Errors reach the reader through the decompressor, which pipeline destroys.
  return pipeline(source, createZstdDecompress(), () => {}).setEncoding('utf8') as unknown as AsyncIterable<string>
}

/** Streams lines. Not readline: that also splits on U+2028/2029, which are legal inside JSON strings. */
export async function* readLines(file: string): AsyncGenerator<string> {
  let pending: string[] = []
  for await (const chunk of openText(file)) {
    let start = 0
    for (let end = chunk.indexOf('\n'); end !== -1; end = chunk.indexOf('\n', start)) {
      pending.push(chunk.slice(start, end))
      yield pending.length === 1 ? pending[0] : pending.join('')
      pending = []
      start = end + 1
    }
    if (start < chunk.length) pending.push(chunk.slice(start))
  }
  if (pending.length) yield pending.join('')
}

/** Whole lines at the start and end of a file; lines cut by the window are left out. No tail when the head is everything. */
export async function readEnds(file: SessionFile, headBytes: number, tailBytes: number): Promise<{ head: string[]; tail: string[]; complete: boolean }> {
  const handle = await open(file.path, 'r')
  try {
    const read = async (length: number, position: number) => {
      const buffer = Buffer.alloc(length)
      const { bytesRead } = await handle.read(buffer, 0, length, position)
      return buffer.toString('utf8', 0, bytesRead).split('\n')
    }
    const complete = file.size <= headBytes
    const head = await read(Math.min(headBytes, file.size), 0)
    if (complete) return { head, tail: [], complete }
    head.pop()
    const tail = tailBytes ? await read(Math.min(tailBytes, file.size), Math.max(0, file.size - tailBytes)) : []
    tail.shift()
    return { head, tail, complete }
  } finally {
    await handle.close()
  }
}

export async function statSession(file: string, sessionId: string): Promise<SessionFile | null> {
  try {
    const info = await stat(file)
    return info.isFile() ? { path: file, sessionId, mtime: info.mtimeMs, size: info.size } : null
  } catch {
    return null
  }
}

export async function mapLimit<T, R>(items: T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await run(items[index])
    }
  }))
  return results
}

export function oneLine(text: string, max = 200): string {
  const line = text.slice(0, max * 4).replace(/\s+/g, ' ').trim()
  return line.length > max ? line.slice(0, max - 1).trimEnd() + '…' : line
}

export const makeTitle = (text: string) => oneLine(text, 80)

export function capOutput(text: string): string {
  if (text.length <= MAX_OUTPUT) return text
  return `${text.slice(0, MAX_OUTPUT)}\n\n[Output truncated: ${text.length - MAX_OUTPUT} more characters]`
}

export function toTime(value: unknown, fallback: number): number {
  const time = typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isNaN(time) ? fallback : time
}

/** Text out of the content shapes both CLIs use: a string, or blocks with `text`. */
export function contentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((block) => {
    if (typeof block === 'string') return block
    if (typeof block?.text === 'string') return block.text
    if (block?.type === 'tool_reference') return String(block.tool_name ?? '')
    return /image/i.test(block?.type ?? '') ? '[Image]' : block?.type === 'document' ? '[Document]' : ''
  }).filter(Boolean).join('\n')
}

const TITLE_KEYS = [
  'command', 'cmd', 'file_path', 'notebook_path', 'pattern', 'url', 'query', 'path', 'description',
  'subject', 'summary', 'title', 'skill', 'plan', 'prompt', 'message',
]

export function toolTitle(name: string, input: unknown): string {
  if (typeof input === 'string') return oneLine(input) || name
  if (!input || typeof input !== 'object') return name
  const fields = input as Json
  for (const key of TITLE_KEYS) {
    const value = fields[key]
    if (typeof value === 'string' && value.trim()) return oneLine(value)
    if (key === 'command' && Array.isArray(value) && value.length) return oneLine(shellCommand(value))
  }
  const question = fields.questions?.[0]?.question
  if (typeof question === 'string') return oneLine(question)
  const first = Object.values(fields).find((value) => typeof value === 'string' && value.trim())
  return first ? oneLine(first) : name
}

/** ['/bin/zsh', '-lc', 'ls'] -> 'ls' */
export function shellCommand(command: unknown): string {
  if (!Array.isArray(command)) return typeof command === 'string' ? command : ''
  return command.length === 3 && /^-l?c$/.test(command[1]) ? String(command[2]) : command.join(' ')
}

/** Builds the message list, one assistant message per turn. */
export class Transcript {
  messages: Message[] = []

  user(id: string, text: string, createdAt: number) {
    this.messages.push({ id, role: 'user', parts: [{ type: 'text', id: `${id}:0`, text }], createdAt, status: 'done' })
  }

  assistant(id: string, part: Part, createdAt: number) {
    let message = this.messages.at(-1)
    if (message?.role !== 'assistant') {
      message = { id, role: 'assistant', parts: [], createdAt, status: 'done' }
      this.messages.push(message)
    }
    message.parts.push(part)
  }
}
