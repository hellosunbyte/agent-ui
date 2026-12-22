export interface DiffLine { kind: 'add' | 'del' | 'same' | 'info'; text: string }

const toLines = (text: string) => {
  if (text === '') return []
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  if (lines.at(-1) === '') lines.pop()
  return lines
}

/** Line diff (longest common subsequence). Very large inputs fall back to "all removed, all added". */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = toLines(before)
  const b = toLines(after)
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let end = 0
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++

  const x = a.slice(start, a.length - end)
  const y = b.slice(start, b.length - end)
  const out: DiffLine[] = a.slice(0, start).map((text) => ({ kind: 'same', text }))
  let i = 0
  let j = 0
  if (x.length * y.length <= 1_000_000) {
    const w = y.length + 1
    const lcs = new Uint32Array((x.length + 1) * w)
    for (let r = x.length - 1; r >= 0; r--)
      for (let c = y.length - 1; c >= 0; c--)
        lcs[r * w + c] = x[r] === y[c] ? lcs[(r + 1) * w + c + 1] + 1 : Math.max(lcs[(r + 1) * w + c], lcs[r * w + c + 1])
    while (i < x.length && j < y.length) {
      if (x[i] === y[j]) {
        out.push({ kind: 'same', text: x[i++] })
        j++
      } else if (lcs[(i + 1) * w + j] >= lcs[i * w + j + 1]) out.push({ kind: 'del', text: x[i++] })
      else out.push({ kind: 'add', text: y[j++] })
    }
  }
  while (i < x.length) out.push({ kind: 'del', text: x[i++] })
  while (j < y.length) out.push({ kind: 'add', text: y[j++] })
  for (const text of a.slice(a.length - end)) out.push({ kind: 'same', text })
  return out
}

/** Reads a ready-made patch text. */
export function parsePatch(patch: string): DiffLine[] {
  return toLines(patch).map((line): DiffLine => {
    if (/^(\+\+\+|---|@@|\*\*\*|diff |index )/.test(line)) return { kind: 'info', text: line }
    if (line[0] === '+') return { kind: 'add', text: line.slice(1) }
    if (line[0] === '-') return { kind: 'del', text: line.slice(1) }
    return { kind: 'same', text: line.replace(/^ /, '') }
  })
}
