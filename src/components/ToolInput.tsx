import { useMemo, useState } from 'react'
import type { DiffLine } from '../lib/diff.ts'
import { describeInput, revealHidden, stripAnsi } from '../lib/tools.ts'
import { Markdown } from './Markdown.tsx'

const MAX_LINES = 300
const SIGNS = { add: '+', del: '−', same: ' ', info: ' ' }

export function DiffView({ lines, file }: { lines: DiffLine[]; file?: string }) {
  const [all, setAll] = useState(false)
  const shown = all ? lines : lines.slice(0, MAX_LINES)
  const added = lines.filter((l) => l.kind === 'add').length
  const removed = lines.filter((l) => l.kind === 'del').length
  return (
    <div className="diff">
      <div className="diff-head">
        {file && <span className="mono ellipsis" title={file}>{revealHidden(file)}</span>}
        <span className="added">+{added}<span className="visually-hidden"> lines added</span></span>
        <span className="removed">−{removed}<span className="visually-hidden"> lines removed</span></span>
      </div>
      <div className="diff-body" tabIndex={0}>
        <div>
          {shown.map((l, i) => <div key={i} className={`diff-line ${l.kind}`}><span aria-hidden="true">{SIGNS[l.kind]}</span>{revealHidden(l.text) || ' '}</div>)}
        </div>
      </div>
      {lines.length > shown.length && <button className="link-btn" onClick={() => setAll(true)}>Show all {lines.length} lines</button>}
    </div>
  )
}

export function PlainText({ text, max = 20_000 }: { text: string; max?: number }) {
  const [all, setAll] = useState(false)
  const clean = useMemo(() => revealHidden(stripAnsi(text)), [text])
  return (
    <>
      <pre className="plain" tabIndex={0}>{all ? clean : clean.slice(0, max)}</pre>
      {!all && clean.length > max && <button className="link-btn" onClick={() => setAll(true)}>Show everything</button>}
    </>
  )
}

const NAMES: Record<string, string> = {
  description: 'What for', url: 'Address', query: 'Search for', pattern: 'Pattern', path: 'Where', prompt: 'Request', timeout: 'Time limit (ms)',
  replace_all: 'Replace everywhere', run_in_background: 'Runs in the background', cwd: 'Folder', reason: 'Reason',
}

/** Shows everything a tool is given, in the most readable form. */
export function ToolInput({ input }: { input: unknown }) {
  const d = useMemo(() => describeInput(input), [input])
  return (
    <>
      {d.command !== undefined && <pre className="plain command" tabIndex={0}>{revealHidden(d.command)}</pre>}
      {d.file && <div className="kv"><span>File</span><code>{revealHidden(d.file)}</code></div>}
      {d.diffs.map((x, i) => <DiffView key={i} lines={x.lines} file={x.file} />)}
      {d.plan && <div className="plan"><Markdown text={d.plan} /></div>}
      {d.rest.map(([name, value], i) => value.length > 80 || value.includes('\n')
        ? <div key={i} className="kv tall">{name && <span>{NAMES[name] ?? name.replace(/_/g, ' ')}</span>}<PlainText text={value} /></div>
        : <div key={i} className="kv">{name && <span>{NAMES[name] ?? name.replace(/_/g, ' ')}</span>}<code>{revealHidden(value)}</code></div>)}
    </>
  )
}
