import type { CSSProperties, ReactNode } from 'react'
import './Menu.css'

export function Menu({ items, value, targets, className, style, ...rest }: { items: ReactNode[]; value?: number; targets?: (string | undefined)[]; className?: string; style?: CSSProperties } & Record<`data-${string}`, unknown>) {
  return (
    <div {...rest} className={`ss-menu${className ? ` ${className}` : ''}`} style={style} role="menu">
      {items.map((item, i) => (
        <div key={i} className="ss-menu__item" data-active={i === value || undefined} data-target={targets?.[i]} role="menuitem">
          {item}
        </div>
      ))}
    </div>
  )
}
