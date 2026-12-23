import { readFile, readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { HttpError } from './http.ts'
import { zip } from './zip.ts'

/** What the agent is told in a chat without a folder. Plain ASCII: for Codex it becomes a TOML string. */
export const WORKSPACE_INSTRUCTIONS = [
  'The user talks to you in a web page, without having chosen a folder, and cannot see the files on this computer.',
  'The current directory is private to this chat. Create every file meant for the user in it, never anywhere else (not on the Desktop, not in /tmp).',
  'When your reply ends, each file you added or changed there is attached to it by itself: pictures are shown, and several scripts or a whole project become one zip.',
  'So do not make a zip yourself unless asked, do not mention paths, and do not tell the user to look for a file on disk: just use its name.',
  'Give a project a subfolder of its own. Save pictures as PNG or JPG unless another format was asked for.',
  'Put helper scripts and other files that only you need in the subfolder .tmp, which is not sent.',
  'Files the user attached are in the current directory too. Keep them, and save a changed version under a new, clear name.',
].join(' ')

/** Relative path, with forward slashes -> something that differs once the file was written to. */
export type Snapshot = Map<string, string>

const MAX_FILES = 20_000
const MAX_ZIP = 200 * 1024 * 1024
const MAX_SEPARATE = 10
const SKIPPED = new Set(['node_modules', '__pycache__', 'venv', '__MACOSX', '.DS_Store'])
const CODE = new Set(('js mjs cjs jsx ts mts cts tsx vue svelte html htm css scss sass less py ipynb rb php java kt kts scala groovy gradle ' +
  'c h cc cpp cxx hpp cs m mm swift go rs zig dart lua pl r jl ex exs erl hs clj ml sh bash zsh fish ps1 bat cmd sql graphql proto ' +
  'json yaml yml toml ini cfg conf xml lock tf').split(' '))
const PICTURE = /\.(png|jpe?g|gif|webp|svg)$/i

export const isPicture = (name: string): boolean => PICTURE.test(name)

/** Files without an extension, such as Makefile and .gitignore, belong to code as well. */
function isCode(file: string): boolean {
  const extension = path.posix.extname(file).slice(1).toLowerCase()
  return !extension || CODE.has(extension)
}

/** Hidden folders, installed packages and links are left out. */
export async function snapshot(root: string): Promise<Snapshot> {
  const found: Snapshot = new Map()
  const visit = async (relative: string): Promise<void> => {
    const entries = await readdir(path.join(root, relative), { withFileTypes: true }).catch(() => [])
    if (relative && entries.some((e) => e.name === 'pyvenv.cfg')) return // a Python environment of any name
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (SKIPPED.has(e.name) || found.size >= MAX_FILES) continue
      const name = relative ? `${relative}/${e.name}` : e.name
      if (e.isDirectory()) {
        if (!e.name.startsWith('.')) await visit(name)
      } else if (e.isFile()) {
        const info = await stat(path.join(root, name)).catch(() => null)
        if (info) found.set(name, `${info.ino}:${info.size}:${info.mtimeMs}`)
      }
    }
  }
  await visit('')
  return found
}

export interface Delivery {
  /** Sent as they are. */
  files: string[]
  /** Sent together; `folder` is '' when it is not one project folder. */
  zip: { folder: string; files: string[] } | null
}

/** One script goes as it is. More of them, or a change inside a project, go as a zip of the whole project, so that it can be run. */
export function planDelivery(before: Snapshot, now: Snapshot): Delivery {
  const all = [...now.keys()]
  const changed = all.filter((f) => before.get(f) !== now.get(f))
  const code = changed.filter(isCode)
  const folderOf = (f: string) => (f.includes('/') ? f.slice(0, f.indexOf('/')) : '')
  const folders = [...new Set(code.map(folderOf))]
  const folder = folders.length === 1 ? folders[0] : ''
  const project = folder ? all.filter((f) => folderOf(f) === folder) : all

  if (code.length > 1 || (folder && project.length > 1)) {
    const inZip = (f: string) => (folder ? folderOf(f) === folder : f.includes('/') || /\.(md|txt)$/i.test(f))
    const separate = changed.filter((f) => !isCode(f) && !inZip(f))
    return separate.length <= MAX_SEPARATE ? { files: separate, zip: { folder, files: project } } : { files: [], zip: { folder: '', files: all } }
  }
  return changed.length <= MAX_SEPARATE ? { files: changed, zip: null } : { files: [], zip: { folder: '', files: changed } }
}

export async function makeZip(root: string, files: string[]): Promise<Buffer> {
  const infos = []
  for (const f of files) infos.push(await stat(path.join(root, f)))
  if (infos.reduce((n, i) => n + i.size, 0) > MAX_ZIP) throw new Error(`Together they are too big for a zip. You can find them in ${root}`)
  const entries = []
  for (const [i, name] of files.entries()) {
    entries.push({ name, data: await readFile(path.join(root, name)), modified: infos[i].mtime, executable: (infos[i].mode & 0o100) !== 0 })
  }
  return zip(entries)
}

/** Safe in a path and in a prompt: no folders, control or direction-changing characters. */
export function cleanName(input: unknown): string {
  const plain = typeof input === 'string' ? input.replace(/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g, '').split(/[/\\]/).at(-1)!.trim() : ''
  const extension = path.extname(plain).slice(0, 20)
  const base = [...plain.slice(0, plain.length - path.extname(plain).length)].slice(0, 60).join('')
  return `${base}${extension}`.replace(/^\.+/, '') || 'file'
}

/** The first free one of photo.jpg, photo-2.jpg, photo-3.jpg… */
export function freeName(name: string, taken: string[]): string {
  const used = new Set(taken.map((t) => t.toLowerCase())) // on a Mac, Photo.jpg and photo.jpg are the same file
  const { name: base, ext } = path.parse(name)
  for (let n = 1; n < 10_000; n++) {
    const next = n === 1 ? name : `${base}-${n}${ext}`
    if (!used.has(next.toLowerCase())) return next
  }
  throw new HttpError(400, `There are too many files called ${name} in this chat`)
}
