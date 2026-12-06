import type { CSSProperties, ReactNode } from 'react'
import type { Rect } from '../measure'
import './Tooltip.css'

export function Tooltip({ show, at, side = 'below', gap = 6, children, className, style, ...rest }: { show: boolean; at: Rect; side?: 'below' | 'above'; gap?: number; children: ReactNode; className?: string; style?: CSSProperties } & Record<`data-${string}`, unknown>) {
  const x = at.x + at.width / 2
  const y = side === 'below' ? at.y + at.height + gap : at.y - gap
  return (
    <span {...rest} className={`ss-tooltip${className ? ` ${className}` : ''}`} data-show={(show && at.width > 0) || undefined} data-side={side} style={{ left: x, top: y, ...style }} role="tooltip">
      <span className="ss-tooltip__label">{children}</span>
    </span>
  )
}
