import { useSyncExternalStore } from 'react'
import { toastError } from './toast.ts'

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    toastError("Couldn't copy. Your browser blocked access to the clipboard.")
    return false
  }
}

export const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
/** Shorter to read: /Users/me/x becomes ~/x. */
export const shortPath = (path: string) => path.replace(/^(\/Users|\/home)\/[^/]+/, '~')

const readHash = () => /^#\/c\/(.+)$/.exec(location.hash)?.[1] ?? ''
const onHash = (l: () => void) => {
  addEventListener('hashchange', l)
  return () => removeEventListener('hashchange', l)
}
/** The open conversation, '' for the new chat screen. */
export function useRoute(): string {
  const id = useSyncExternalStore(onHash, readHash)
  try {
    return decodeURIComponent(id)
  } catch {
    return ''
  }
}
export const openChat = (id: string) => void (location.hash = `#/c/${encodeURIComponent(id)}`)
export const openNewChat = () => void (location.hash = '#/')

export const isMac = /Mac|iPhone|iPad/.test(navigator.userAgent)
export const isNarrow = () => matchMedia('(max-width: 767px)').matches
