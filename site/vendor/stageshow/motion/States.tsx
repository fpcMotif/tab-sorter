import type { CSSProperties, ReactNode } from 'react'
import { useReducedMotion } from '../reduced-motion'
import './States.css'

export function States<K extends string>({ value, states, align = 'center', className, style, ...rest }: { value: K; states: Record<K, ReactNode>;  align?: 'start' | 'center' | 'end'; className?: string; style?: CSSProperties } & Record<`data-${string}`, unknown>) {
  const reduced = useReducedMotion()
  return (
    <span {...rest} className={`ss-states${className ? ` ${className}` : ''}`} data-align={align} data-reduced={reduced || undefined} style={style}>
      {(Object.keys(states) as K[]).map((k) => (
        <span key={k} className="ss-states__item" data-on={k === value || undefined} aria-hidden={k !== value || undefined}>
          {states[k]}
        </span>
      ))}
    </span>
  )
}
