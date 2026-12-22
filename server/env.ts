import { accessSync, constants, statSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

export function expandHome(p: string): string {
  if (p === '~') return homedir()
  return p.startsWith('~/') ? path.join(homedir(), p.slice(2)) : p
}

/** Environment for a CLI: ours, minus what would make it think it runs inside another agent. */
export function childEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue
    if (key === 'CLAUDECODE' || key === 'CLAUDE_CONFIG_DIR' || key === 'AI_AGENT' || key.startsWith('CLAUDE_CODE_')) continue
    // Set by a Claude session for its own children, if we were started from one.
    if (process.env.CLAUDECODE && (key === 'CLAUDE_EFFORT' || key === 'CLAUDE_PID')) continue
    env[key] = value
  }
  Object.assign(env, extra)
  const dirs = (env.PATH ?? '').split(path.delimiter).filter(Boolean)
  // Started from a GUI or service, PATH is often missing these.
  for (const dir of [path.join(homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', path.dirname(process.execPath)]) {
    if (!dirs.includes(dir)) dirs.push(dir)
  }
  env.PATH = dirs.join(path.delimiter)
  return env
}

/** Absolute path of an executable, or null. */
export function findCommand(command: string, env: Record<string, string>): string | null {
  const expanded = expandHome(command)
  const candidates = expanded.includes('/')
    ? path.isAbsolute(expanded) ? [expanded] : []
    : (env.PATH ?? '').split(path.delimiter).filter(path.isAbsolute).map((dir) => path.join(dir, expanded))
  for (const file of candidates) {
    try {
      if (!statSync(file).isFile()) continue
      accessSync(file, constants.X_OK)
      return file
    } catch {}
  }
  return null
}

export function shellQuote(s: string): string {
  return `'${s.replaceAll("'", `'\\''`)}'`
}
