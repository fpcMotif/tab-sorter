import { useEffect, useRef, type ReactNode } from 'react'
import { useReducedMotion } from '../reduced-motion'
import type { Rect } from '../measure'
import { warn } from '../util'
import './Fly.css'

export interface FlyProps {

  from: Rect
  to: Rect

  go: boolean

  held?: boolean

  duration?: number
  children: ReactNode
  className?: string
}

export function Fly({ from: liveFrom, to: liveTo, go, held: shownAtRest = false, duration = 750, children, className }: FlyProps) {
  const reduced = useReducedMotion()

  const held = useRef<{ from: Rect; to: Rect } | null>(null)
  if (!go) held.current = null
  else if (!held.current) held.current = { from: liveFrom, to: liveTo }
  const { from: start, to } = held.current ?? { from: liveFrom, to: liveTo }

  const from = start.width ? start : { ...start, width: to.width || 1, height: to.height || 1 }
  const at = go ? to : from
  const ms = reduced ? 0 : duration
  const sx = at.width / (from.width || 1)

  const body = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = body.current?.firstElementChild as HTMLElement | null
    if (!el || !start.width) return
    if (Math.abs(el.offsetWidth - from.width) > 1 || Math.abs(el.offsetHeight - from.height) > 1)
      warn(`Fly: the child is ${el.offsetWidth}×${el.offsetHeight} but takes off from ${Math.round(from.width)}×${Math.round(from.height)}. Draw it at the start size, and pass the landing element's own rect as \`to\`.`)
  }, [from.width, from.height, start.width])
  return (

    <div
      className={`ss-fly${className ? ` ${className}` : ''}`}
      data-go={go || undefined}
      data-held={shownAtRest || undefined}
      style={{
        visibility: go || shownAtRest ? undefined : 'hidden',
        left: from.x,
        top: from.y,
        width: from.width,
        height: from.height,
        transform: `translateX(${at.x - from.x}px)`,

        transition: `transform ${ms}ms cubic-bezier(0.35, 0, 0.2, 1)`,
      }}
    >
      <div
        style={{
          transform: `translateY(${at.y - from.y}px) scale(${sx})`,
          transformOrigin: '0 0',
          transition: `transform ${ms}ms cubic-bezier(0.3, 0.6, 0.15, 1)`,
        }}
      >
        <div ref={body} className="ss-fly__lift" style={go ? { animationDuration: `${ms}ms` } : undefined}>
          {children}
        </div>
      </div>
    </div>
  )
}
