import { useEffect, useRef, useState } from 'react'

type TypedTextProps = {
  text: string
  /** Animate only when this changes (e.g. names <-> numbers); other text changes apply instantly */
  modeKey: unknown
  /** Total time to erase the old text and type the new one */
  durationMs: number
}

/** Shows text; when modeKey changes, "backspaces" the old text and types the new one. */
export function TypedText({ text, modeKey, durationMs }: TypedTextProps) {
  const [shown, setShown] = useState(text)
  const prev = useRef({ text, modeKey })

  useEffect(() => {
    const from = prev.current.text
    const modeChanged = prev.current.modeKey !== modeKey
    prev.current = { text, modeKey }

    const steps = from.length + text.length
    if (!modeChanged || durationMs <= 0 || from === text || steps === 0) {
      setShown(text)
      return
    }

    let i = 0
    const id = setInterval(() => {
      i++
      setShown(i <= from.length ? from.slice(0, from.length - i) : text.slice(0, i - from.length))
      if (i >= steps) clearInterval(id)
    }, durationMs / steps)
    return () => clearInterval(id)
  }, [text, modeKey, durationMs])

  return <>{shown}</>
}
