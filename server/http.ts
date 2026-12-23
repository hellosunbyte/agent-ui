import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'

export class HttpError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

const MAX_BODY = 4 * 1024 * 1024
const LOCAL_HOST = /^(localhost|127\.0\.0\.1)(:\d{1,5})?$/i

/** This server runs programs. Only pages of this machine may talk to it, whatever the user is browsing. */
export function guard(req: IncomingMessage): void {
  if (!LOCAL_HOST.test(req.headers.host ?? '')) throw new HttpError(403, 'Open Agent UI through localhost or 127.0.0.1') // DNS rebinding
  const { origin } = req.headers
  // Exactly this address: a page on another localhost port is another website too.
  if (origin !== undefined && origin !== `http://${req.headers.host}`) throw new HttpError(403, 'Requests from other websites are not allowed')
  const site = req.headers['sec-fetch-site']
  if (site === 'cross-site' || (site === 'same-site' && req.url?.startsWith('/api'))) throw new HttpError(403, 'Requests from other websites are not allowed')
  const hasBody = req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length'] ?? 0) > 0
  // Forms and "simple" cross-origin requests cannot send this type without a preflight.
  if (hasBody && !/^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')) throw new HttpError(415, 'Send JSON (content-type: application/json)')
}

export async function readJson(req: IncomingMessage, max = MAX_BODY): Promise<Record<string, unknown>> {
  const tooLong = () => new HttpError(413, 'This is too long to send')
  if (Number(req.headers['content-length'] ?? 0) > max) throw tooLong()
  // Not `for await`: leaving that loop early destroys the socket, and with it the error reply.
  const body = await new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      if ((size += chunk.length) > max) {
        // Keep reading but drop it: hanging up on an upload can make the browser miss the reply.
        chunks.length = 0
        reject(tooLong())
      } else chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
    req.on('close', () => reject(new HttpError(400, 'The request was cut off')))
  })
  let value: unknown
  try { value = JSON.parse(body.toString('utf8')) } catch { throw new HttpError(400, 'The request is not valid JSON') }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, 'Expected a JSON object')
  return value as Record<string, unknown>
}

export function sendJson(res: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body), 'cache-control': 'no-store' })
  res.end(body)
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.wasm': 'application/wasm',
}

export async function sendImage(res: ServerResponse, file: string): Promise<void> {
  const data = await readFile(file).catch(() => null)
  if (!data) throw new HttpError(404, 'This image no longer exists')
  res.writeHead(200, {
    'content-type': MIME[path.extname(file).toLowerCase()], 'content-length': data.length, 'cache-control': 'private, max-age=31536000, immutable',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox", // an SVG can hold scripts
  })
  res.end(data)
}

/** Always as a download: a page opened from here could otherwise use this server's API. */
export async function sendDownload(res: ServerResponse, file: string): Promise<void> {
  const info = await stat(file).catch(() => null)
  if (!info?.isFile()) throw new HttpError(404, 'This file no longer exists')
  const name = encodeURIComponent(path.basename(file)).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)
  res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': info.size, 'content-disposition': `attachment; filename*=UTF-8''${name}`, 'cache-control': 'no-store' })
  sendStream(res, file)
}

export async function serveStatic(req: IncomingMessage, res: ServerResponse, root: string, pathname: string): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Not allowed')
  let decoded: string
  try { decoded = decodeURIComponent(pathname) } catch { throw new HttpError(400, 'Bad address') }
  if (decoded.includes('\0')) throw new HttpError(400, 'Bad address')
  let file = path.join(root, decoded)
  if (file !== root && !file.startsWith(root + path.sep)) throw new HttpError(403, 'Not allowed')
  let info = await stat(file).catch(() => null)
  if (!info?.isFile()) {
    if (path.extname(file) && file !== root) throw new HttpError(404, 'Not found')
    file = path.join(root, 'index.html') // the page's own routes
    info = await stat(file).catch(() => null)
    if (!info) throw new HttpError(503, 'The web page is not built yet. Run "npm start" (or "npm run build").')
  }
  res.writeHead(200, {
    'content-type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
    'content-length': info.size,
    'cache-control': decoded.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
  })
  if (req.method === 'HEAD') { res.end(); return }
  sendStream(res, file)
}

function sendStream(res: ServerResponse, file: string): void {
  const stream = createReadStream(file)
  stream.on('error', () => res.destroy())
  res.on('close', () => stream.destroy())
  stream.pipe(res)
}
