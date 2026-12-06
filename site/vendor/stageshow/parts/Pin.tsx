import type { HTMLAttributes } from 'react'
import { useLook } from '../looks'
import './Pin.css'

export interface PinProps extends HTMLAttributes<HTMLSpanElement> {

  name?: string
  src?: string
  size?: number

  corner?: 'bl' | 'br' | 'tl' | 'tr'

  tone?: 'accent' | 'ink'

  selected?: boolean
}

export function Pin({ name = '', src, size = 24, corner = 'bl', tone = 'accent', selected, className, style, ...rest }: PinProps) {
  const { fidelity } = useLook()
  const plain = fidelity === 'minimal'
  return (
    <span
      {...rest}
      className={`ss-pin${className ? ` ${className}` : ''}`}
      data-corner={corner}
      data-tone={tone}
      data-selected={selected || undefined}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.42), ...style }}
    >
      <span className="ss-pin__face">{src && !plain ? <img src={src} alt="" /> : plain ? null : name.trim()[0]?.toUpperCase()}</span>
    </span>
  )
}
