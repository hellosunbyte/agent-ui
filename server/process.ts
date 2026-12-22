import { execFile, spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { plainText } from './adapters/terminal-text.ts'

const KILL_AFTER_MS = 3000
const STDERR_TAIL = 8000

export interface ProcessResult {
  code: number | null
  signal: NodeJS.Signals | null
  stderr: string
  /** Could not be started at all. */
  spawnError?: string
}

export interface RunningProcess {
  /** False when the program no longer accepts input. */
  write(text: string): boolean
  endInput(): void
  stop(): void
  done: Promise<ProcessResult>
}

const live = new Set<ChildProcess>()

/** Last resort for abrupt exits: nothing asynchronous can run any more. */
export function killAllNow(): void {
  for (const child of live) signalGroup(child, 'SIGKILL')
}

function signalGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (!child.pid) return
  try { process.kill(-child.pid, signal) } catch {}
}

interface Proc { pid: number; ppid: number; started: string }

function processTable(): Promise<Proc[]> {
  return new Promise((resolve) => {
    execFile('/bin/ps', ['-axo', 'pid=,ppid=,lstart='], { timeout: 1000, maxBuffer: 16 << 20 }, (_error, stdout) => {
      const rows: Proc[] = []
      for (const line of String(stdout ?? '').split('\n')) {
        const m = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line)
        if (m) rows.push({ pid: Number(m[1]), ppid: Number(m[2]), started: m[3] })
      }
      resolve(rows)
    })
  })
}

async function descendants(root: number): Promise<Proc[]> {
  const table = await processTable()
  const found: Proc[] = []
  const parents = [root]
  for (let i = 0; i < parents.length; i++) {
    for (const p of table) {
      if (p.ppid !== parents[i] || parents.includes(p.pid)) continue
      parents.push(p.pid)
      found.push(p)
    }
  }
  return found
}

export function runProcess(options: {
  command: string
  args: string[]
  cwd: string
  env: Record<string, string>
  onStdout(text: string): void
}): RunningProcess {
  let child: ChildProcess
  try {
    // detached: its own process group, so stopping reaches the commands it started too.
    child = spawn(options.command, options.args, { cwd: options.cwd, env: options.env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] })
  } catch (error) {
    return {
      write: () => false, endInput() {}, stop() {},
      done: Promise.resolve({ code: null, signal: null, stderr: '', spawnError: (error as Error).message }),
    }
  }
  live.add(child)
  const stdin = child.stdin!
  const stdout = child.stdout!
  const stderrStream = child.stderr!
  let stderr = ''
  let settled = false
  let stopping = false
  let treeBeforeStop: Proc[] = []
  let killTimer: NodeJS.Timeout | undefined

  stdin.on('error', () => {}) // EPIPE: it exited without reading; the exit code tells the story.
  stdout.on('error', () => {})
  stderrStream.on('error', () => {})
  stdout.setEncoding('utf8')
  stdout.on('data', (text: string) => { if (!settled) options.onStdout(text) })
  stderrStream.setEncoding('utf8')
  stderrStream.on('data', (text: string) => { stderr = (stderr + text).slice(-STDERR_TAIL) })

  /** CLIs often put commands in process groups of their own, which signalling ours would miss. */
  async function killRest(): Promise<void> {
    signalGroup(child, 'SIGKILL')
    if (!treeBeforeStop.length) return
    const now = new Map((await processTable()).map((p) => [p.pid, p.started]))
    for (const p of treeBeforeStop) {
      if (now.get(p.pid) !== p.started) continue // gone, or the pid was reused
      try { process.kill(p.pid, 'SIGKILL') } catch {}
    }
  }

  const done = new Promise<ProcessResult>((resolve) => {
    const settle = async (result: Omit<ProcessResult, 'stderr'>) => {
      if (settled) return
      settled = true
      clearTimeout(killTimer)
      if (stopping) await killRest()
      live.delete(child)
      stdin.destroy()
      stdout.destroy()
      stderrStream.destroy()
      resolve({ ...result, stderr: plainText(stderr).trim() })
    }
    child.on('error', (error) => { if (child.pid === undefined) void settle({ code: null, signal: null, spawnError: error.message }) })
    child.on('close', (code, signal) => void settle({ code, signal }))
    // A background command that inherited the pipes would hold 'close' back forever.
    child.on('exit', (code, signal) => { setTimeout(() => void settle({ code, signal }), stopping ? 200 : 1000) })
  })

  return {
    write(text) {
      if (settled || stdin.destroyed || stdin.writableEnded) return false
      stdin.write(text)
      return true
    },
    endInput() {
      if (!stdin.destroyed && !stdin.writableEnded) stdin.end()
    },
    stop() {
      if (stopping || settled || !child.pid) return
      stopping = true
      const pid = child.pid
      killTimer = setTimeout(() => void killRest(), KILL_AFTER_MS)
      void descendants(pid).then((tree) => {
        treeBeforeStop = tree
        signalGroup(child, 'SIGINT')
      })
    },
    done,
  }
}
