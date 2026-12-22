export type Json = Record<string, any>

/** Calls back once per JSON object line, however the text was chunked. Other lines are ignored. */
export function jsonLines(onObject: (value: Json) => void): { push(text: string): void; end(): void } {
  let chunks: string[] = []
  const line = (text: string) => {
    let value: unknown
    try { value = JSON.parse(text) } catch { return }
    if (value && typeof value === 'object' && !Array.isArray(value)) onObject(value as Json)
  }
  return {
    push(text) {
      const lines = text.split('\n')
      const last = lines.pop()!
      for (const l of lines) {
        line(chunks.length ? chunks.join('') + l : l)
        chunks = []
      }
      if (last) chunks.push(last)
    },
    end() {
      const rest = chunks.join('')
      chunks = []
      if (rest) line(rest)
    },
  }
}

const MAX_OUTPUT = 100_000
export function capOutput(text: string): string {
  return text.length > MAX_OUTPUT ? `${text.slice(0, MAX_OUTPUT)}\n… (${text.length - MAX_OUTPUT} more characters not shown)` : text
}

export function oneLine(text: string, max = 200): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

/** Text of a tool result: a string, or a list of content blocks. */
export function contentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return content == null ? '' : JSON.stringify(content, null, 2)
  return content.map((block) => {
    if (typeof block === 'string') return block
    if (typeof block?.text === 'string') return block.text
    if (block?.type === 'image') return '[image]'
    return block?.type ? `[${block.type}]` : ''
  }).filter(Boolean).join('\n')
}

const TITLE_KEYS = ['command', 'file_path', 'notebook_path', 'path', 'pattern', 'query', 'url', 'skill', 'description', 'prompt', 'subject']
export function toolTitle(name: string, input: unknown): string {
  if (input && typeof input === 'object') {
    for (const key of TITLE_KEYS) {
      const value = (input as Json)[key]
      if (typeof value === 'string' && value.trim()) return oneLine(value)
    }
  }
  return name
}
