/** Splits one line into arguments the way a shell would for plain words and quotes. Nothing is expanded. */
export function splitArgs(line: string): string[] {
  const args: string[] = []
  let current = ''
  let started = false
  let quote = ''
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (quote) {
      if (ch === quote) quote = ''
      else if (ch === '\\' && quote === '"' && (line[i + 1] === '"' || line[i + 1] === '\\')) current += line[++i]
      else current += ch
    } else if (ch === '"' || ch === "'") {
      quote = ch
      started = true
    } else if (ch === '\\' && i + 1 < line.length) {
      current += line[++i]
      started = true
    } else if (/\s/.test(ch)) {
      if (started) args.push(current)
      current = ''
      started = false
    } else {
      current += ch
      started = true
    }
  }
  if (quote) throw new Error(`A ${quote === '"' ? 'double' : 'single'} quote is opened but never closed.`)
  if (started) args.push(current)
  return args
}

/** The inverse of splitArgs. */
export function joinArgs(args: string[]): string {
  return args
    .map((a) => (a !== '' && !/[\s"'\\]/.test(a) ? a : `"${a.replace(/["\\]/g, '\\$&')}"`))
    .join(' ')
}

/** "NAME=value" per line. */
export function parseEnv(text: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line) continue
    const at = line.indexOf('=')
    const name = line.slice(0, at).trim()
    if (at < 1 || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error(`“${line}” should look like NAME=value.`)
    env[name] = line.slice(at + 1).trim()
  }
  return env
}

export const formatEnv = (env: Record<string, string>) =>
  Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n')
