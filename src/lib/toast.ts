import { useSyncExternalStore } from 'react'
import { errorText } from './api.ts'

export interface Toast { id: number; kind: 'error' | 'info'; text: string }

let toasts: Toast[] = []
let nextId = 1
const listeners = new Set<() => void>()

function set(next: Toast[]) {
  toasts = next
  for (const l of listeners) l()
}

export const dismiss = (id: number) => set(toasts.filter((t) => t.id !== id))

function add(kind: Toast['kind'], text: string, ms: number) {
  const id = nextId++
  set([...toasts.filter((t) => t.text !== text), { id, kind, text }].slice(-3))
  setTimeout(() => dismiss(id), ms)
}

export const toastInfo = (text: string) => add('info', text, 5000)
export const toastError = (e: unknown) => add('error', typeof e === 'string' ? e : errorText(e), 12_000)

export const useToasts = () =>
  useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), () => toasts)
