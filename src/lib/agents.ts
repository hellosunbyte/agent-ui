import type { Agent, PermissionMode } from '../../shared/types.ts'

export interface AgentLook { monogram: string; hue: number }

const HUES = [22, 160, 258, 205, 335, 90, 290, 48]

function monogram(name: string): string {
  const words = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  if (!words.length) return '?'
  return (words.length === 1 ? words[0].slice(0, 2) : words[0][0] + words.at(-1)![0]).toUpperCase()
}

/** Colours go by position in the list, so that similar agents (several Claude profiles) never look the same. */
export function agentLook(agents: Agent[], id: string): AgentLook | null {
  const i = agents.findIndex((a) => a.id === id)
  return i < 0 ? null : { monogram: monogram(agents[i].name), hue: HUES[i % HUES.length] }
}

export interface Option { id: string; label: string; description?: string; risky?: boolean }

export function modelOptions(agent: Agent, current: string): Option[] {
  const options: Option[] = agent.models.map((m) => ({ id: m.id, label: m.label || m.id || 'Default model' }))
  const has = (id: string) => options.some((o) => o.id === id)
  if (!agent.defaultModel && options.length && !has('')) options.unshift({ id: '', label: 'Default model', description: `Whatever ${agent.name} is set to use` })
  if (current && !has(current)) options.push({ id: current, label: current })
  return options
}

export function effortOptions(agent: Agent, model: string): Option[] {
  const efforts = agent.models.find((m) => m.id === model)?.efforts ?? []
  return efforts.length ? [{ id: '', label: 'Default thinking', description: `Whatever ${agent.name} is set to use` }, ...efforts] : []
}

export const startEffort = (agent: Agent, model: string, remembered = '') =>
  effortOptions(agent, model).some((o) => o.id === remembered) ? remembered : ''

export const modeOptions = (agent: Agent): Option[] =>
  agent.permissionModes.map((m) => ({ id: m.id, label: m.label, description: m.description, risky: m.id === 'full' }))

export const startModel = (agent: Agent, remembered?: string) =>
  remembered !== undefined && (remembered === '' ? !agent.defaultModel : agent.models.some((m) => m.id === remembered)) ? remembered : agent.defaultModel

export function startMode(agent: Agent, remembered?: string): PermissionMode | undefined {
  const modes = agent.permissionModes
  return (modes.find((m) => m.id === remembered) ?? modes.find((m) => m.id !== 'full') ?? modes[0])?.id
}
