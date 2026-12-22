import { useCallback, useEffect, useRef, useState } from 'react'

/** Keeps a growing list scrolled to its end, until the reader scrolls up. */
export function useStickToBottom() {
  const scroller = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const [atBottom, setAtBottom] = useState(true)

  const toBottom = useCallback(() => {
    stick.current = true
    setAtBottom(true)
    const s = scroller.current
    if (s) s.scrollTop = s.scrollHeight
  }, [])

  useEffect(() => {
    const s = scroller.current!
    let last = s.scrollTop
    const distance = () => s.scrollHeight - s.scrollTop - s.clientHeight
    const onScroll = () => {
      const d = distance()
      // Any move up lets go at once; otherwise a streaming reply would pull the reader back down.
      if (s.scrollTop < last - 1 && d > 4) stick.current = false
      else if (d < 40) stick.current = true
      last = s.scrollTop
      setAtBottom(stick.current || d < 40)
    }
    const pin = () => {
      if (stick.current) s.scrollTop = s.scrollHeight
      else setAtBottom(distance() < 40)
    }
    const observer = new ResizeObserver(pin)
    observer.observe(content.current!)
    observer.observe(s)
    s.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      observer.disconnect()
      s.removeEventListener('scroll', onScroll)
    }
  }, [])

  return { scroller, content, atBottom, toBottom }
}
