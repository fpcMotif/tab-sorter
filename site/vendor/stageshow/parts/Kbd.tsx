import type { HTMLAttributes } from 'react'
import './Kbd.css'

export function Kbd({ keys, plain, className, ...rest }: HTMLAttributes<HTMLSpanElement> & { keys: string[]; plain?: boolean }) {
  return (
    <span {...rest} className={`ss-kbd${className ? ` ${className}` : ''}`} data-plain={plain || undefined} aria-label={keys.join(' ')}>
      {keys.map((k, i) => <kbd key={i} className="ss-kbd__key">{k}</kbd>)}
    </span>
  )
}
