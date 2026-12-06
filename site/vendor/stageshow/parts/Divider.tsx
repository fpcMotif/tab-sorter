import type { HTMLAttributes } from 'react'
import './Divider.css'

export function Divider({ vertical, inset = 0, className, style, ...rest }: HTMLAttributes<HTMLSpanElement> & { vertical?: boolean; inset?: number }) {
  return (
    <span
      role="separator"
      aria-orientation={vertical ? 'vertical' : 'horizontal'}
      {...rest}
      className={`ss-divider${className ? ` ${className}` : ''}`}
      data-vertical={vertical || undefined}
      style={inset ? { ...style, marginInline: inset } : style}
    />
  )
}
