import type { Part, ToolPart } from '../../shared/types.ts'

export type Block = { kind: 'part'; part: Part } | { kind: 'tools'; id: string; parts: Part[]; count: number; failed: number }

const GROUP_FROM = 4

const isFinishedTool = (p: Part): p is ToolPart => p.type === 'tool' && p.status !== 'running'
/** May sit between tools of a group without breaking it up. */
const isQuiet = (p: Part) => p.type === 'reasoning' || (p.type === 'text' && !p.text.trim()) ||
  (p.type === 'permission' && p.status === 'allowed' && !p.questions)

export function groupParts(parts: Part[]): Block[] {
  const out: Block[] = []
  let i = 0
  while (i < parts.length) {
    if (isFinishedTool(parts[i])) {
      let end = i + 1 // just after the last finished tool of this run
      for (let j = i + 1; j < parts.length && (isFinishedTool(parts[j]) || isQuiet(parts[j])); j++) {
        if (isFinishedTool(parts[j])) end = j + 1
      }
      const run = parts.slice(i, end)
      const tools = run.filter(isFinishedTool)
      if (tools.length >= GROUP_FROM) {
        out.push({ kind: 'tools', id: `group-${run[0].id}`, parts: run, count: tools.length, failed: tools.filter((t) => t.status === 'error').length })
        i = end
        continue
      }
    }
    out.push({ kind: 'part', part: parts[i++] })
  }
  return out
}

export const textOf = (parts: Part[]) =>
  parts.flatMap((p) => (p.type === 'text' && p.text.trim() ? [p.text.trim()] : [])).join('\n\n')

/** Splits markdown into independent blocks, so only the last one is parsed again while a reply streams in. */
export function splitMarkdown(text: string): string[] {
  if (/^ {0,3}\[[^\]\n]+\]:/m.test(text)) return [text] // link and footnote definitions apply to the whole text
  const blocks: string[] = []
  let current: string[] = []
  let fence = ''
  let blank = false
  for (const line of text.split('\n')) {
    const mark = /^\s*(`{3,}|~{3,})(.*)$/.exec(line)
    // Indented lines and list items may belong to the list before them.
    if (blank && !fence && line.trim() && !/^(\s|[-*+] |\d+[.)] )/.test(line)) {
      blocks.push(current.join('\n'))
      current = []
    }
    if (mark) {
      if (!fence) fence = mark[1]
      else if (mark[1][0] === fence[0] && mark[1].length >= fence.length && !mark[2].trim()) fence = ''
    }
    blank = !line.trim()
    current.push(line)
  }
  blocks.push(current.join('\n'))
  return blocks.filter((b) => b.trim())
}
