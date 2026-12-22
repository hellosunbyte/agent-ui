import type { McpInput } from '../../shared/types.ts'

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isEntry = (v: unknown) => isRecord(v) && ['command', 'url', 'serverUrl', 'httpUrl'].some((k) => typeof v[k] === 'string')
const texts = (v: unknown) => (isRecord(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, String(x ?? '')])) : {})

/** Reads the JSON that MCP servers give in their instructions, for Claude, Cursor, VS Code and the like. */
export function parseMcpJson(text: string): McpInput[] {
  let value: unknown
  // Instructions often show only the inner part, without the outer braces.
  for (const attempt of [text, `{${text.trim().replace(/,$/, '')}}`]) {
    try { value = JSON.parse(attempt); break } catch {}
  }
  if (!isRecord(value)) throw new Error("This isn't valid JSON. Copy the whole block, including its brackets.")
  if (isEntry(value)) throw new Error('The name is missing. Copy the part around it too, like {"name": {…}}.')
  const inner = [value.mcpServers, value.servers, isRecord(value.mcp) ? value.mcp.servers : undefined, value].find(isRecord)!
  const found = Object.entries(inner).filter(([, v]) => isEntry(v)) as [string, Record<string, unknown>][]
  if (!found.length) throw new Error('No MCP server was found in this text.')
  return found.map(([name, v]) => {
    const url = [v.url, v.serverUrl, v.httpUrl].find((u) => typeof u === 'string') as string | undefined
    return {
      name: name.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40),
      command: url ? '' : String(v.command), args: !url && Array.isArray(v.args) ? v.args.map(String) : [], env: url ? {} : texts(v.env),
      url: url ?? '', headers: url ? texts(v.headers) : {}, enabled: true,
    }
  })
}

/** "Name: value" per line. */
export function parseHeaders(text: string): Record<string, string> {
  const headers: Record<string, string> = {}
  for (const line of text.split('\n').map((l) => l.trim()).filter(Boolean)) {
    const at = line.indexOf(':')
    if (at < 1) throw new Error(`“${line}” should look like Name: value.`)
    headers[line.slice(0, at).trim()] = line.slice(at + 1).trim()
  }
  return headers
}
export const formatHeaders = (headers: Record<string, string>) => Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join('\n')
