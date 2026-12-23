import { constants } from 'node:fs'
import { copyFile, mkdir, readFile, readdir, rm, stat } from 'node:fs/promises'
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

export const MAX_FILES = 20_000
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

/** What compilers leave behind: the folder, and the file next to it that shows it is theirs. */
const BUILT: Record<string, RegExp> = {
  target: /^(Cargo\.toml|pom\.xml)$/,
  build: /^(build\.gradle(\.kts)?|CMakeLists\.txt|pubspec\.yaml)$/,
  obj: /\.(cs|fs|vb)proj$/,
  bin: /\.(cs|fs|vb)proj$/,
}

export async function versionOf(file: string): Promise<string | null> {
  const info = await stat(file).catch(() => null)
  return info && `${info.size}:${info.mtimeMs}`
}

/** Hidden folders, installed packages, build output, Aider's own logs and links are left out. Outer folders come first, in case there are too many files. */
export async function snapshot(root: string): Promise<Snapshot> {
  const found: Snapshot = new Map()
  const folders = ['']
  for (const folder of folders) { // grows meanwhile
    const entries = await readdir(path.join(root, folder), { withFileTypes: true }).catch(() => [])
    if (folder && entries.some((e) => e.name === 'pyvenv.cfg')) continue // a Python environment of any name
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (SKIPPED.has(e.name) || e.name.startsWith('.aider')) continue
      const name = folder ? `${folder}/${e.name}` : e.name
      if (e.isDirectory()) {
        const sign = Object.hasOwn(BUILT, e.name) ? BUILT[e.name] : null
        if (!e.name.startsWith('.') && !(sign && entries.some((x) => sign.test(x.name)))) folders.push(name)
      } else if (e.isFile()) {
        if (found.size >= MAX_FILES) return found
        const version = await versionOf(path.join(root, name))
        if (version) found.set(name, version)
      }
    }
  }
  return found
}

export const changedFiles = (before: Snapshot, now: Snapshot): string[] => [...now.keys()].filter((f) => before.get(f) !== now.get(f))

export interface Delivery {
  /** Sent as they are. */
  files: string[]
  /** Sent together; `folder` is '' when it is not one project folder. */
  zip: { folder: string; files: string[] } | null
}

/** One script goes as it is. More of them, or a change inside a project, go as a zip of the whole project, so that it can be run. */
export function planDelivery(before: Snapshot, now: Snapshot): Delivery {
  const all = [...now.keys()]
  const changed = changedFiles(before, now)
  const code = changed.filter(isCode)
  const folderOf = (f: string) => (f.includes('/') ? f.slice(0, f.indexOf('/')) : '')
  const folders = [...new Set(code.map(folderOf))]
  const folder = folders.length === 1 ? folders[0] : ''
  const project = folder ? all.filter((f) => folderOf(f) === folder) : all

  if (code.length > 1 || (folder && project.length > 1)) {
    const inZip = (f: string) => (folder ? folderOf(f) === folder : f.includes('/') || /\.(md|txt)$/i.test(f))
    const separate = changed.filter((f) => !isCode(f) && !inZip(f))
    return separate.length <= MAX_SEPARATE ? { files: separate, zip: { folder, files: project } } : { files: [], zip: { folder: '', files: [...new Set([...project, ...changed])] } }
  }
  return changed.length <= MAX_SEPARATE ? { files: changed, zip: null } : { files: [], zip: { folder: '', files: changed } }
}

/** For a zip that is not one project folder: leaves out what has nothing to do with the changed files, such as documents the user attached earlier. */
export async function relatedFiles(root: string, files: string[], changed: string[]): Promise<string[]> {
  const top = (f: string) => f.split('/')[0].normalize('NFC')
  const touched = new Set(changed.map(top))
  const certain = (f: string) => touched.has(top(f)) || (!f.includes('/') && (isCode(f) || /^(readme|requirements|licen[sc]e)/i.test(f)))
  let code = ''
  for (const f of files) {
    if (!certain(f) || !isCode(f)) continue
    const info = await stat(path.join(root, f)).catch(() => null)
    if (info && info.size < 1024 * 1024) code += `${await readFile(path.join(root, f), 'utf8').catch(() => '')}\n`
  }
  code = code.normalize('NFC')
  return files.filter((f) => certain(f) || code.includes(top(f)))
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

/** Copies files to a folder that may hold other things: a file or project whose name is taken there gets a new one. All or nothing. */
export async function copyInto(from: string, files: string[], to: string): Promise<void> {
  const taken = await readdir(to)
  const names = new Map<string, string>() // of what is directly in the folder
  try {
    for (const file of files) {
      const [top, ...rest] = file.split('/')
      let name = names.get(top)
      if (!name) {
        name = freeName(top, taken)
        if (rest.length) await mkdir(path.join(to, name)) // fails if it has appeared meanwhile
        taken.push(name)
        names.set(top, name)
      }
      const target = path.join(to, name, ...rest)
      await mkdir(path.dirname(target), { recursive: true })
      await copyFile(path.join(from, file), target, constants.COPYFILE_EXCL)
    }
  } catch (error) {
    await Promise.all([...names.values()].map((name) => rm(path.join(to, name), { recursive: true, force: true })))
    throw new HttpError(500, `The files could not be copied, so the folder was not changed. ${(error as Error).message}`)
  }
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
  // On a Mac, Photo.jpg and photo.jpg are the same file, and so are both ways to write an accented letter.
  const same = (s: string) => s.normalize('NFC').toLowerCase()
  const used = new Set(taken.map((t) => same(t)))
  const { name: base, ext } = path.parse(name)
  for (let n = 1; n < 10_000; n++) {
    const next = n === 1 ? name : `${base}-${n}${ext}`
    if (!used.has(same(next))) return next
  }
  throw new HttpError(400, `There are too many files called ${name} in this chat`)
}
