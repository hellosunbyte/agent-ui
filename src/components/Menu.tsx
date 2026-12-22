import { Check } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'

export interface MenuItem {
  id: string
  label: string
  description?: string
  icon?: ReactNode
  checked?: boolean
  danger?: boolean
  disabled?: boolean
  onSelect: () => void
}

/** A button with a keyboard operable menu. The menu sits in the browser's top layer, so nothing clips it. */
export function Menu({ label, trigger, items, className = '', side = 'bottom', disabled }: {
  label: string; trigger: ReactNode; items: MenuItem[]; className?: string; side?: 'top' | 'bottom'; disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    if (!open) return
    const m = menu.current!
    m.showPopover()
    const b = button.current!.getBoundingClientRect()
    const { width, height } = m.getBoundingClientRect()
    const above = b.top - height - 6
    const below = b.bottom + 6
    const top = side === 'top' ? (above >= 8 ? above : below) : below + height <= innerHeight - 8 ? below : above
    m.style.left = `${Math.max(8, Math.min(b.left, innerWidth - width - 8))}px`
    m.style.top = `${Math.max(8, Math.min(top, innerHeight - height - 8))}px`
    const first = m.querySelector<HTMLElement>('[aria-checked="true"]:not([aria-disabled="true"])') ?? m.querySelector<HTMLElement>('[role^=menuitem]')
    first?.focus({ preventScroll: true })
  }, [open, side])

  useEffect(() => {
    if (!open) return
    const outside = (e: Event) => {
      const t = e.target as Node
      if (!menu.current?.contains(t) && !button.current?.contains(t)) setOpen(false)
    }
    const scrolled = (e: Event) => { if ((e.target as Node).contains(button.current)) setOpen(false) }
    const close = () => setOpen(false)
    addEventListener('pointerdown', outside, true)
    addEventListener('scroll', scrolled, true)
    addEventListener('resize', close)
    return () => {
      removeEventListener('pointerdown', outside, true)
      removeEventListener('scroll', scrolled, true)
      removeEventListener('resize', close)
    }
  }, [open])

  const close = () => {
    setOpen(false)
    button.current?.focus()
  }
  const onKeyDown = (e: KeyboardEvent) => {
    const all = [...menu.current!.querySelectorAll<HTMLElement>('[role^=menuitem]')]
    const at = all.indexOf(document.activeElement as HTMLElement)
    const go = (i: number) => all[(i + all.length) % all.length]?.focus()
    if (e.key === 'ArrowDown') go(at + 1)
    else if (e.key === 'ArrowUp') go(at - 1)
    else if (e.key === 'Home') go(0)
    else if (e.key === 'End') go(-1)
    else if (e.key === 'Escape') close()
    else if (e.key === 'Tab') return setOpen(false)
    else return
    e.preventDefault()
    e.stopPropagation()
  }

  return (
    <>
      <button
        ref={button} type="button" className={className} aria-label={label} title={label} disabled={disabled}
        aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}
        onKeyDown={(e) => { if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); setOpen(true) } }}
      >
        {trigger}
      </button>
      {open && (
        <div ref={menu} popover="manual" role="menu" aria-label={label} className="menu" onKeyDown={onKeyDown}>
          {items.map((item) => (
            <button
              key={item.id} type="button" tabIndex={-1} className={`menu-item ${item.danger ? 'danger' : ''}`}
              role={item.checked === undefined ? 'menuitem' : 'menuitemradio'} aria-checked={item.checked} aria-disabled={item.disabled}
              onClick={() => {
                if (item.disabled) return
                close()
                item.onSelect()
              }}
            >
              {item.icon}
              <span className="menu-text">
                <span>{item.label}</span>
                {item.description && <small>{item.description}</small>}
              </span>
              {item.checked && <Check size={16} className="menu-check" />}
            </button>
          ))}
        </div>
      )}
    </>
  )
}
