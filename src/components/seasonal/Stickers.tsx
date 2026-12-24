import type { StickerId } from '../../lib/seasonal/types'

/**
 * Seasonal AI sticker assets — static inline SVGs only.
 *
 * Premium, minimal treatment: small, flat, single-accent decorations for
 * UI corners. No animation, no external images, no HTML strings.
 * Rendered pointer-events-none and aria-hidden by SeasonalLayer.
 */

export function Sticker({ id, color, size = 28 }: { id: StickerId; color: string; size?: number }) {
  const common = {
    viewBox: '0 0 24 24',
    width: size,
    height: size,
    'aria-hidden': true as const,
    focusable: false as const,
    className: 'seasonal-sticker',
  }
  switch (id) {
    case 'wreath':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="9" fill="none" stroke={color} strokeWidth="2.4" strokeDasharray="4 3" />
          <circle cx="12" cy="12" r="4.6" fill={color} opacity="0.35" />
          <circle cx="12" cy="3.4" r="1.4" fill={color} />
          <circle cx="20.4" cy="12" r="1.4" fill={color} />
          <circle cx="3.6" cy="12" r="1.4" fill={color} />
          <circle cx="12" cy="20.6" r="1.4" fill={color} />
        </svg>
      )
    case 'pine-branch':
      return (
        <svg {...common}>
          <path d="M4 20 C9 14 13 9 20 4 C17 11 12 17 6 20 Z" fill={color} opacity="0.85" />
          <path d="M7 17 C10 13 13 10 17 7" stroke="#ffffff" strokeWidth="0.8" opacity="0.5" fill="none" />
        </svg>
      )
    case 'holly':
      return (
        <svg {...common}>
          <path d="M8 18 C5 13 5 7 9 4 C10.5 9 10 14 8 18 Z" fill={color} opacity="0.9" />
          <path d="M16 18 C19 13 19 7 15 4 C13.5 9 14 14 16 18 Z" fill={color} opacity="0.7" />
          <circle cx="12" cy="19" r="1.6" fill={color} />
        </svg>
      )
    case 'bell':
      return (
        <svg {...common}>
          <path d="M12 3 C7.5 7 6.5 11 6.5 15 L17.5 15 C17.5 11 16.5 7 12 3 Z" fill={color} opacity="0.9" />
          <circle cx="12" cy="17.5" r="1.8" fill={color} />
          <path d="M12 3 L12 1.6" stroke={color} strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      )
    case 'ornament':
      return (
        <svg {...common}>
          <circle cx="12" cy="13" r="7" fill={color} opacity="0.9" />
          <rect x="10" y="3" width="4" height="3" rx="1" fill={color} />
          <ellipse cx="9.4" cy="10" rx="1.6" ry="2.6" fill="#ffffff" opacity="0.45" transform="rotate(-18 9.4 10)" />
        </svg>
      )
    case 'star':
      return (
        <svg {...common}>
          <path d="M12 2 L14.4 8.6 L21.5 9 L16 13.2 L17.6 20.2 L12 16.4 L6.4 20.2 L8 13.2 L2.5 9 L9.6 8.6 Z" fill={color} />
        </svg>
      )
    case 'diya':
      return (
        <svg {...common}>
          <path d="M3 12 H21 C21 17.5 16.8 21 12 21 C7.2 21 3 17.5 3 12 Z" fill={color} opacity="0.9" />
          <path d="M12 11 C13.6 8.4 13.4 5.8 12 3.4 C10.6 5.8 10.4 8.4 12 11 Z" fill={color} />
        </svg>
      )
    case 'lantern':
      return (
        <svg {...common}>
          <path d="M10 2 H14 L15 4 H9 Z" fill={color} opacity="0.9" />
          <rect x="7" y="4" width="10" height="13" rx="4" fill={color} opacity="0.85" />
          <path d="M12 6 C13.4 8.4 13.2 11.6 12 14.4 C10.6 11.6 10.4 8.4 12 6 Z" fill="#ffffff" opacity="0.55" />
          <path d="M10 19 H14 L15 22 H9 Z" fill={color} opacity="0.9" />
        </svg>
      )
    case 'petal-branch':
      return (
        <svg {...common}>
          <path d="M3 21 C8 15 14 9 21 4" stroke={color} strokeWidth="1.6" fill="none" strokeLinecap="round" />
          <ellipse cx="8" cy="13" rx="2.6" ry="4.4" fill={color} opacity="0.85" transform="rotate(-35 8 13)" />
          <ellipse cx="13.5" cy="9" rx="2.4" ry="4" fill={color} opacity="0.7" transform="rotate(-35 13.5 9)" />
          <ellipse cx="18" cy="5.6" rx="2.2" ry="3.6" fill={color} opacity="0.6" transform="rotate(-35 18 5.6)" />
        </svg>
      )
    case 'color-dot':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="7" fill={color} opacity="0.85" />
          <circle cx="9.5" cy="9.5" r="2" fill="#ffffff" opacity="0.4" />
        </svg>
      )
    case 'pumpkin':
      return (
        <svg {...common}>
          <ellipse cx="12" cy="13.5" rx="8.5" ry="6.5" fill={color} opacity="0.9" />
          <ellipse cx="12" cy="13.5" rx="4.5" ry="6.5" fill={color} opacity="0.6" />
          <path d="M12 7 C12 5 13 3.6 14.4 3" stroke={color} strokeWidth="1.6" fill="none" strokeLinecap="round" />
        </svg>
      )
    case 'leaf':
      return (
        <svg {...common}>
          <path d="M20 4 C10 4.6 4.6 10 4 20 C13.6 19.4 19.4 14 20 4 Z" fill={color} opacity="0.9" />
          <path d="M5.5 18.5 C9 13 13.5 8.5 18.5 5.5" stroke="#ffffff" strokeWidth="0.9" opacity="0.45" fill="none" />
        </svg>
      )
    case 'flag':
      return (
        <svg {...common}>
          <path d="M5 22 V3" stroke={color} strokeWidth="1.8" strokeLinecap="round" />
          <path d="M5 4 H19 L16.5 8 L19 12 H5 Z" fill={color} opacity="0.9" />
        </svg>
      )
    case 'spark':
      return (
        <svg {...common}>
          <path d="M12 2 L13.4 9.6 L21 12 L13.4 14.4 L12 22 L10.6 14.4 L3 12 L10.6 9.6 Z" fill={color} />
        </svg>
      )
    case 'snowflake':
      return (
        <svg {...common}>
          <path d="M12 2 V22 M3.5 7 L20.5 17 M20.5 7 L3.5 17" stroke={color} strokeWidth="1.8" strokeLinecap="round" />
          <circle cx="12" cy="12" r="2.2" fill={color} />
        </svg>
      )
  }
}
