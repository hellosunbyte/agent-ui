import { CircleAlert, CircleCheck, X } from 'lucide-react'
import { dismiss, useToasts } from '../lib/toast.ts'

/** Shown in the page and in every open dialog, because a modal dialog covers and disables the page. */
export function Toasts() {
  const toasts = useToasts()
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`} role={t.kind === 'error' ? 'alert' : undefined}>
          {t.kind === 'error' ? <CircleAlert size={18} /> : <CircleCheck size={18} />}
          <span>{t.text}</span>
          <button className="icon-btn small" aria-label="Dismiss" onClick={() => dismiss(t.id)}><X size={16} /></button>
        </div>
      ))}
    </div>
  )
}
