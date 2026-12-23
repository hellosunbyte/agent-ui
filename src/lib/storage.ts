/** localStorage that never throws (private windows, full storage). */
export const storage = {
  get(key: string): string {
    try {
      return localStorage.getItem(`agent-ui:${key}`) ?? ''
    } catch {
      return ''
    }
  },
  set(key: string, value: string) {
    try {
      if (value) localStorage.setItem(`agent-ui:${key}`, value)
      else localStorage.removeItem(`agent-ui:${key}`)
    } catch { /* only a convenience */ }
  },
}

export interface Choice {
  model?: string
  effort?: string
  mode?: string
  /** The mode for chats without a folder, where there is less to protect. */
  workspaceMode?: string
}

export function rememberedChoice(agentId: string): Choice {
  try {
    const v: unknown = JSON.parse(storage.get(`choice:${agentId}`) || '{}')
    return v && typeof v === 'object' ? (v as Choice) : {}
  } catch {
    return {}
  }
}
export const rememberChoice = (agentId: string, change: Choice) =>
  storage.set(`choice:${agentId}`, JSON.stringify({ ...rememberedChoice(agentId), ...change }))

export function recentFolders(): string[] {
  try {
    const v: unknown = JSON.parse(storage.get('folders') || '[]')
    return Array.isArray(v) ? v.filter((f) => typeof f === 'string') : []
  } catch {
    return []
  }
}
export const rememberFolder = (path: string) =>
  storage.set('folders', JSON.stringify([path, ...recentFolders().filter((f) => f !== path)].slice(0, 8)))

export const draftKey = (id: string) => `draft:${id}`

export type Theme = 'system' | 'light' | 'dark'
export function currentTheme(): Theme {
  const t = storage.get('theme')
  return t === 'light' || t === 'dark' ? t : 'system'
}
export function applyTheme(theme: Theme) {
  storage.set('theme', theme === 'system' ? '' : theme)
  document.documentElement.dataset.theme = theme
}
