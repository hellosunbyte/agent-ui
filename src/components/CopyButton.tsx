import { Check, Copy } from 'lucide-react'
import { useState } from 'react'
import { copyText } from '../lib/util.ts'

export function CopyButton({ text, label = 'Copy', withText }: { text: () => string; label?: string; withText?: boolean }) {
  const [done, setDone] = useState(false)
  return (
    <button
      className={withText ? 'copy-btn' : 'icon-btn small'} aria-label={done ? 'Copied' : label} title={label}
      onClick={async () => {
        if (!(await copyText(text()))) return
        setDone(true)
        setTimeout(() => setDone(false), 1500)
      }}
    >
      {done ? <Check size={15} /> : <Copy size={15} />}{withText && <span>{done ? 'Copied' : 'Copy'}</span>}
    </button>
  )
}
