// Started by Codex in place of an MCP server that has environment variables. They come in one variable of
// Codex's own environment (named by the first argument), so that they never show up in a command line.
import { spawn } from 'node:child_process'

const [variable, command, ...args] = process.argv.slice(2)
const { [variable]: own = '{}', ...env } = process.env
const child = spawn(command, args, { stdio: 'inherit', env: { ...env, ...JSON.parse(own) } })
child.on('error', (error) => {
  console.error(error.message)
  process.exit(127)
})
child.on('exit', (code) => process.exit(code ?? 1))
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(signal, () => child.kill(signal))
