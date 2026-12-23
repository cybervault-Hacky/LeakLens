import type { DecorationShape } from '../../lib/seasonal/types'

/**
 * Approved decorative assets — tiny inline SVGs only.
 *
 * There are deliberately NO external images, no HTML strings and no
 * dangerouslySetInnerHTML anywhere in the seasonal layer; shapes are React
 * elements with a single `fill` of an already-approved palette color.
 */

const VIEW = '0 0 12 12'

export function ShapeSvg({ shape, color }: { shape: DecorationShape; color: string }) {
  switch (shape) {
    case 'dot':
      return (
        <svg viewBox={VIEW} aria-hidden="true" focusable="false">
          <circle cx="6" cy="6" r="3.4" fill={color} />
        </svg>
      )
    case 'petal':
      return (
        <svg viewBox={VIEW} aria-hidden="true" focusable="false">
          <ellipse cx="6" cy="6" rx="2.6" ry="4.8" fill={color} transform="rotate(35 6 6)" />
        </svg>
      )
    case 'star':
      return (
        <svg viewBox={VIEW} aria-hidden="true" focusable="false">
          <path
            d="M6 0.5 L7.1 4.9 L11.5 6 L7.1 7.1 L6 11.5 L4.9 7.1 L0.5 6 L4.9 4.9 Z"
            fill={color}
          />
        </svg>
      )
    case 'leaf':
      return (
        <svg viewBox={VIEW} aria-hidden="true" focusable="false">
          <path
            d="M10.8 1.2 C6 1.4 2.4 3.6 1.6 8.4 C4.6 9.6 8.4 8.2 9.8 4.4 C10.4 6 10.2 8.4 8.6 10.6 C11.4 8.6 12.2 4.4 10.8 1.2 Z"
            fill={color}
          />
        </svg>
      )
    case 'diamond':
      return (
        <svg viewBox={VIEW} aria-hidden="true" focusable="false">
          <path d="M6 0.8 L10.4 6 L6 11.2 L1.6 6 Z" fill={color} />
        </svg>
      )
    case 'flame':
      return (
        <svg viewBox={VIEW} aria-hidden="true" focusable="false">
          <path d="M6 0.6 C8.6 3.6 9.8 6.6 6 11.4 C2.2 6.6 3.4 3.6 6 0.6 Z" fill={color} />
        </svg>
      )
  }
}
