import type { CSSProperties } from 'react'
import { agentLook } from '../lib/agents.ts'
import { useApp } from '../lib/useAppData.ts'

export function AgentBadge({ id, size = 20 }: { id: string; size?: number }) {
  const { agents } = useApp()
  const look = agentLook(agents ?? [], id)
  const name = agents?.find((a) => a.id === id)?.name
  const style = { '--hue': look?.hue, '--size': `${size}px` } as CSSProperties
  return <span className={`badge ${look ? '' : 'unknown'}`} style={style} title={name} aria-hidden="true">{look?.monogram ?? '?'}</span>
}
