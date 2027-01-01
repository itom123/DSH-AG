import { icon, iconGrid, iconMiter } from '../../assets/icons.ts'
import { agIcons } from '../../assets/icon-map.ts'

/** The icon AG's React parts draw: a suite drawing by its AG or suite name. */
export function iconFor(React) {
  const { createElement: h } = React
  return function Icon({ name, size = 16 }) {
    const art = icon(agIcons[name] ?? name)
    return (
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${iconGrid} ${iconGrid}`}
        strokeLinejoin="miter"
        strokeLinecap="square"
        fill="none"
        data-ag-icon={name}
        aria-hidden="true"
      >
        {art.d && (
          <path d={art.d} stroke="currentColor" strokeWidth={art.stroke} strokeMiterlimit={iconMiter} />
        )}
        {art.f && <path d={art.f} fill="currentColor" />}
      </svg>
    )
  }
}
