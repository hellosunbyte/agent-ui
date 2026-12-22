export interface DateGroup<T> { label: string; items: T[] }

const daysBefore = (now: number, days: number) => {
  const d = new Date(now)
  d.setHours(0, 0, 0, 0)
  d.setDate(d.getDate() - days) // calendar days, so clock changes don't shift the limits
  return d.getTime()
}

export function groupByDate<T extends { updatedAt: number }>(items: T[], now = Date.now()): DateGroup<T>[] {
  const limits: [string, number][] = [
    ['Today', daysBefore(now, 0)],
    ['Yesterday', daysBefore(now, 1)],
    ['Previous 7 days', daysBefore(now, 7)],
    ['Older', -Infinity],
  ]
  const groups = limits.map(([label]) => ({ label, items: [] as T[] }))
  for (const item of [...items].sort((a, b) => b.updatedAt - a.updatedAt)) {
    groups[limits.findIndex(([, from]) => item.updatedAt >= from)].items.push(item)
  }
  return groups.filter((g) => g.items.length > 0)
}

export function timeAgo(time: number, now = Date.now()): string {
  const minutes = Math.floor((now - time) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return hours === 1 ? '1 hour ago' : `${hours} hours ago`
  const days = Math.floor(hours / 24)
  if (days < 7) return days === 1 ? '1 day ago' : `${days} days ago`
  const date = new Date(time)
  const sameYear = date.getFullYear() === new Date(now).getFullYear()
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: sameYear ? undefined : 'numeric' })
}

export function resetText(time: number, now = Date.now()): string {
  const minutes = Math.ceil((time - now) / 60_000)
  if (minutes <= 0) return 'Has just reset'
  if (minutes < 60) return `Resets in ${minutes} min`
  if (minutes < 24 * 60) return `Resets in ${Math.floor(minutes / 60)} h ${minutes % 60} min`
  return `Resets ${new Date(time).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}`
}
