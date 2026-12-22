#!/usr/bin/env node
import { appendFileSync, readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const args = process.argv.slice(2)
if (args[0] === 'app-server') {
  const results = {
    'mcpServerStatus/list': { data: [
      { name: 'later', serverInfo: { name: 'x' }, tools: { c: {} }, toolsError: null, authStatus: 'unsupported' },
      { name: 'locked', serverInfo: null, tools: {}, toolsError: 'auth', authStatus: 'notLoggedIn' }] },
    'mcpServer/oauth/login': { authorizationUrl: 'javascript:alert(1)' },
    'account/read': { account: { email: 'x@y.z', planType: 'plus' } },
    'account/rateLimits/read': { rateLimits: { primary: { usedPercent: 7, windowDurationMins: 300, resetsAt: 1800000000 }, secondary: { usedPercent: 1, windowDurationMins: 43200, resetsAt: null } } },
  }
  for await (const text of createInterface({ input: process.stdin })) {
    const { id, method } = JSON.parse(text)
    if (id !== undefined) console.log(JSON.stringify({ id, result: results[method] ?? {} }))
  }
  process.exit()
}
const mcp = Object.entries(process.env).filter(([k]) => k.startsWith('AGENT_UI_MCP'))
const prompt = readFileSync(0, 'utf8')
if (process.env.FAKE_LOG) appendFileSync(process.env.FAKE_LOG, `${JSON.stringify({ args, prompt, ...(mcp.length && { mcp: Object.fromEntries(mcp) }) })}\n`)
const out = (value) => console.log(JSON.stringify(value))
const item = (type, value) => out({ type: `item.${type}`, item: value })

out({ type: 'thread.started', thread_id: '01a29d1a-657a-70d3-82c1-19d004adf5e5' })
out({ type: 'turn.started' })
if (prompt.startsWith('fail')) {
  const message = JSON.stringify({ type: 'error', status: 400, error: { message: 'The model is not supported' } })
  item('completed', { id: 'item_0', type: 'error', message: 'Model metadata for `x` not found. Defaulting to fallback metadata' })
  out({ type: 'error', message })
  out({ type: 'turn.failed', error: { message } })
  process.exitCode = 1
} else {
  out({ type: 'error', message: 'Reconnecting... 1/5' })
  item('completed', { id: 'item_r', type: 'reasoning', text: 'Thinking it over' })
  item('started', { id: 'item_0', type: 'command_execution', command: "/bin/zsh -lc 'echo hi'", aggregated_output: '', exit_code: null, status: 'in_progress' })
  item('completed', { id: 'item_0', type: 'command_execution', command: "/bin/zsh -lc 'echo hi'", aggregated_output: 'hi\n', exit_code: 0, status: 'completed' })
  item('completed', { id: 'item_1', type: 'command_execution', command: 'false', aggregated_output: '', exit_code: 1, status: 'failed' })
  item('completed', { id: 'item_2', type: 'file_change', changes: [{ path: '/a/b.txt', kind: 'add' }], status: 'completed' })
  item('completed', { id: 'item_3', type: 'agent_message', text: 'done' })
  out({ type: 'turn.completed', usage: { input_tokens: 40, cached_input_tokens: 30, output_tokens: 6 } })
}
