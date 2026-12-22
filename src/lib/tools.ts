import { diffLines, parsePatch, type DiffLine } from './diff.ts'

/** What a tool call does, taken from the shape of its input, so it works for any agent. */
export interface ToolDetails {
  command?: string
  file?: string
  diffs: { file?: string; lines: DiffLine[] }[]
  /** Markdown (the plan an agent wants approved). */
  plan?: string
  /** Everything not covered above. Never dropped: the user must see all of what they approve. */
  rest: [name: string, value: string][]
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown) => (typeof v === 'string' ? v : undefined)
const show = (v: unknown) => (typeof v === 'string' ? v : (JSON.stringify(v, null, 2) ?? String(v)))

export function describeInput(input: unknown): ToolDetails {
  const d: ToolDetails = { diffs: [], rest: [] }
  if (input === undefined || input === null || input === '') return d
  if (!isRecord(input)) return { ...d, rest: [['', show(input)]] }
  const left = new Map(Object.entries(input))
  const take = (key: string) => {
    left.delete(key)
    return input[key]
  }

  if (typeof input.command === 'string') d.command = str(take('command'))
  else if (Array.isArray(input.command) && input.command.every((c) => typeof c === 'string')) {
    d.command = (take('command') as string[]).map((c) => (/^[\w@%+=:,./-]+$/.test(c) ? c : `'${c.replaceAll("'", `'\\''`)}'`)).join(' ')
  }

  const fileKey = ['file_path', 'notebook_path'].find((k) => str(input[k]))
  if (fileKey) d.file = str(take(fileKey))

  if (str(input.old_string) !== undefined && str(input.new_string) !== undefined) {
    d.diffs.push({ lines: diffLines(str(take('old_string'))!, str(take('new_string'))!) })
  }
  if (Array.isArray(input.edits) && input.edits.every((e) => isRecord(e) && str(e.old_string) !== undefined && str(e.new_string) !== undefined)) {
    for (const e of take('edits') as Record<string, unknown>[]) {
      d.diffs.push({ lines: diffLines(e.old_string as string, e.new_string as string) })
      const { old_string: _o, new_string: _n, ...more } = e
      if (Object.keys(more).length) d.rest.push(['edit', show(more)])
    }
  }
  if (d.file && str(input.content) !== undefined) d.diffs.push({ lines: diffLines('', str(take('content'))!) })
  for (const key of ['diff', 'patch', 'unified_diff']) {
    if (str(input[key])) d.diffs.push({ lines: parsePatch(str(take(key))!) })
  }
  if (Array.isArray(input.changes) && input.changes.length && input.changes.every((c) => isRecord(c) && str(c.path) && str(c.diff) !== undefined)) {
    for (const c of take('changes') as Record<string, unknown>[]) {
      d.diffs.push({ file: c.path as string, lines: parsePatch(c.diff as string) })
      const { path: _p, diff: _d, ...more } = c
      if (Object.keys(more).length) d.rest.push([c.path as string, show(more)])
    }
  }
  if (str(input.plan)) d.plan = str(take('plan'))
  for (const [key, value] of left) if (value !== undefined && value !== null) d.rest.push([key, show(value)])
  return d
}

const LABELS: Record<string, string> = {
  bash: 'Run command', shell: 'Run command', command: 'Run command', commandexecution: 'Run command', exec: 'Run command',
  bashoutput: 'Check command', killshell: 'Stop command', killbash: 'Stop command',
  read: 'Read file', edit: 'Edit file', multiedit: 'Edit file', write: 'Write file', notebookedit: 'Edit notebook',
  filechange: 'Change files', applypatch: 'Change files',
  glob: 'Find files', grep: 'Search in files', ls: 'List folder',
  webfetch: 'Open web page', websearch: 'Search the web',
  task: 'Ask a helper', agent: 'Ask a helper', todowrite: 'Update to-do list', todolist: 'Update to-do list',
  exitplanmode: 'Plan ready', askuserquestion: 'Question for you', skill: 'Use a skill', toolsearch: 'Look for tools',
}

export type ToolIcon = 'terminal' | 'read' | 'edit' | 'search' | 'web' | 'agent' | 'list' | 'other'

export function toolLabel(name: string): string {
  const known = LABELS[name.toLowerCase().replace(/[_\s-]/g, '')]
  if (known) return known
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name)
  return (mcp ? `${mcp[1]}: ${mcp[2]}` : name).replace(/_/g, ' ')
}

export function toolIcon(name: string): ToolIcon {
  const n = name.toLowerCase()
  if (n.startsWith('mcp__')) return 'other'
  if (/web|fetch/.test(n)) return 'web'
  if (/bash|shell|command|exec/.test(n)) return 'terminal'
  if (/edit|write|patch|change/.test(n)) return 'edit'
  if (/todo|plan/.test(n)) return 'list'
  if (/glob|grep|search|^ls$/.test(n)) return 'search'
  if (/read/.test(n)) return 'read'
  if (/task|agent/.test(n)) return 'agent'
  return 'other'
}

/** Makes invisible and direction-changing characters visible, so text can't look like something it is not. */
export const revealHidden = (text: string) =>
  text.replace(/\r\n/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g,
    (c) => `\\u{${c.charCodeAt(0).toString(16)}}`)

export const stripAnsi = (text: string) => text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '')
