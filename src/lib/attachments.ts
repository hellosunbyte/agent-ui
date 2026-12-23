import type { FileInput, ImageInput, SendMessage } from '../../shared/types.ts'

/** Waiting to be sent. */
export type Attachment = { id: string } & (({ kind: 'image'; preview: string } & ImageInput) | ({ kind: 'file'; size: number } & FileInput))

const MAX_ATTACHMENTS = 10
const MAX_FILE = 25 * 1024 * 1024
/** In base64 characters; the server takes 70 MB. */
const MAX_TOTAL = 65_000_000
const TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
/** The models scale larger pictures down anyway, and refuse files over about 5 MB. */
const MAX_EDGE = 2000
const MAX_BYTES = 3_500_000

/** Unsent ones per conversation, like text drafts but only until the page is reloaded. */
const drafts = new Map<string, Attachment[]>()
export const attachmentDraft = (id: string): Attachment[] => drafts.get(id) ?? []
export const setAttachmentDraft = (id: string, list: Attachment[]) => void (list.length ? drafts.set(id, list) : drafts.delete(id))

const readUrl = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const r = new FileReader()
  r.onload = () => resolve(String(r.result))
  r.onerror = () => reject(new Error("This file can't be read."))
  r.readAsDataURL(blob)
})

/** Makes the picture small enough to send, and turns other formats (HEIC, TIFF…) into one the models know. */
async function toImage(file: File): Promise<Attachment> {
  let blob: Blob = file
  const bitmap = await createImageBitmap(file).catch(() => null)
  if (!bitmap) throw new Error("This image can't be opened here. Try a PNG or JPEG.")
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height))
  if (scale < 1 || file.size > MAX_BYTES || !TYPES.includes(file.type)) {
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const context = canvas.getContext('2d')!
    context.imageSmoothingQuality = 'high'
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    const encode = (type: string) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.9))
    let small = file.type === 'image/jpeg' ? null : await encode('image/png') // keeps text in screenshots sharp
    if (!small || small.size > MAX_BYTES) {
      context.globalCompositeOperation = 'destination-over' // JPEG has no transparency
      context.fillStyle = '#fff'
      context.fillRect(0, 0, canvas.width, canvas.height)
      small = await encode('image/jpeg')
    }
    if (!small) throw new Error("This image can't be prepared for sending.")
    blob = small
  }
  bitmap.close()
  const preview = await readUrl(blob)
  return { kind: 'image', id: crypto.randomUUID(), preview, name: file.name, mediaType: blob.type as ImageInput['mediaType'], data: preview.slice(preview.indexOf(',') + 1) }
}

async function toFile(file: File): Promise<Attachment> {
  if (file.size > MAX_FILE) throw new Error(`${file.name} is too big. Files can be at most 25 MB.`)
  const url = await readUrl(file).catch(() => { throw new Error(`${file.name} can't be read. A folder can't be attached: choose it as the chat's folder instead.`) })
  if (!file.size) throw new Error(`${file.name} is empty.`)
  return { kind: 'file', id: crypto.randomUUID(), name: file.name, size: file.size, data: url.slice(url.indexOf(',') + 1) }
}

/** Pictures go to the model directly; anything else, also a picture this browser can't open, as a file. */
export const toAttachment = (file: File): Promise<Attachment> =>
  file.type.startsWith('image/') ? toImage(file).catch(() => toFile(file)) : toFile(file)

export function toMessage(text: string, attachments: Attachment[]): SendMessage {
  return {
    text,
    images: attachments.flatMap((a) => (a.kind === 'image' ? [{ mediaType: a.mediaType, data: a.data, name: a.name }] : [])),
    files: attachments.flatMap((a) => (a.kind === 'file' ? [{ name: a.name, data: a.data }] : [])),
  }
}

/** Why `next` can't be added, or ''. */
export function noRoom(now: Attachment[], next: Attachment): string {
  if (now.length >= MAX_ATTACHMENTS) return `You can send up to ${MAX_ATTACHMENTS} files at once.`
  return [...now, next].reduce((n, a) => n + a.data.length, 0) > MAX_TOTAL ? 'Together these are too big. Send them in separate messages.' : ''
}

/** Files in a paste or drop. Office apps add a picture of copied text: then the text is what was meant. */
export function filesIn(transfer: DataTransfer | null): File[] {
  if (!transfer) return []
  const files = [...transfer.files]
  const names = new Set(files.map((f) => f.name))
  // Finder puts the names of copied files along as text.
  const text = transfer.getData('text/plain').split(/[\r\n]+/).some((l) => l.trim() && !names.has(l.trim().split('/').at(-1)!))
  return text && files.every((f) => f.type.startsWith('image/')) ? [] : files
}

export const formatSize = (bytes: number) =>
  bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB`
    : bytes < 1024 ** 3 ? `${(bytes / 1024 ** 2).toFixed(1)} MB` : `${(bytes / 1024 ** 3).toFixed(1)} GB`
