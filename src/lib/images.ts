import type { ImageInput } from '../../shared/types.ts'

/** An image waiting to be sent. */
export interface Attachment extends ImageInput { id: string; preview: string }

export const MAX_IMAGES = 10
const TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']
/** The models scale larger pictures down anyway, and refuse files over about 5 MB. */
const MAX_EDGE = 2000
const MAX_BYTES = 3_500_000

/** Unsent images per conversation, like text drafts but only until the page is reloaded. */
const drafts = new Map<string, Attachment[]>()
export const imageDraft = (id: string): Attachment[] => drafts.get(id) ?? []
export const setImageDraft = (id: string, images: Attachment[]) => void (images.length ? drafts.set(id, images) : drafts.delete(id))

const readUrl = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const r = new FileReader()
  r.onload = () => resolve(String(r.result))
  r.onerror = () => reject(new Error("This image can't be read."))
  r.readAsDataURL(blob)
})

/** Makes the picture small enough to send, and turns other formats (HEIC, TIFF…) into one the models know. */
export async function toAttachment(file: Blob): Promise<Attachment> {
  let blob = file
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
  return { id: crypto.randomUUID(), preview, mediaType: blob.type as ImageInput['mediaType'], data: preview.slice(preview.indexOf(',') + 1) }
}

/** Pictures in a paste or drop. Office apps add a picture of copied text: then the text is what was meant. */
export function imagesIn(transfer: DataTransfer | null): File[] {
  if (!transfer) return []
  const files = [...transfer.files].filter((f) => f.type.startsWith('image/'))
  return files.length && transfer.getData('text/plain').trim() ? [] : files
}
